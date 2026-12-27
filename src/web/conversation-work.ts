// Make Work Items from a Conversation (#145, #148): the one path the web
// thread's Create and a chat's Make it a Work Item button (#179) both take,
// through the same checks as New work.
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { type OfferLinks, offerWaits } from "../domain/offer-links.ts";
import { transcript } from "./conversations.ts";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationFile } from "../db/conversation-files.ts";
import {
  ATTACHMENTS_DIR,
  fileName,
  filesDir,
  itemFilesDir,
} from "../runner/attachments.ts";
import { internalDir } from "../runner/workspace.ts";
import type { Telemetry } from "../telemetry/metrics.ts";
import { createNewWork, readNewWorkOptions } from "./newWork.ts";

/** What making Work Items from a Conversation needs of the registry. */
export type WorkRegistry = Pick<
  FactoryRegistry,
  "store" | "conversations" | "conversationHolds" | "byFactoryId" | "config"
>;

/** One Work Item as the Operator left the draft. */
export interface WorkDraft {
  title: string;
  request: string;
  repo: string | null;
  spec: boolean;
  /** At Home, or when linked: the factory it is made in. */
  factory?: string;
}

/** Linked Work Items as drafted: each with the earlier entries it waits for (#46). */
export type LinkedDraft = WorkDraft & OfferLinks;

export type MadeWorkItems =
  | {
      ok: true;
      item: { id: number; title: string };
      items: { id: number; title: string }[];
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 502;
      error: { code: string; message: string };
    };

/** "a", "a and b", "a, b and c". */
const listed = (parts: readonly string[]) =>
  parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

const refuse = (
  status: 400 | 404 | 409,
  code: string,
  message: string,
): MadeWorkItems => ({ ok: false, status, error: { code, message } });

/**
 * Make the draft's Work Item, and its Linked Work Items in order, each
 * waiting for the entries it names (#46), from Conversation `id`: all checked
 * before any is made, each linking back, each carrying the transcript (#180);
 * the Conversation says what was made.
 */
export async function makeConversationWorkItems(
  registry: WorkRegistry,
  id: number,
  draft: WorkDraft & { linked: LinkedDraft[] },
): Promise<MadeWorkItems> {
  // It reads and writes the Conversation across awaits: a delete waits (#237).
  const release = registry.conversationHolds.hold(id);
  try {
    return await makeWorkItems(registry, id, draft);
  } finally {
    release();
  }
}

async function makeWorkItems(
  registry: WorkRegistry,
  id: number,
  draft: WorkDraft & { linked: LinkedDraft[] },
): Promise<MadeWorkItems> {
  const links = offerWaits(draft.linked);
  if (!links.ok) return refuse(400, "invalid", links.reason);
  /** What each entry waits for, by position; the first for nothing. */
  const waits = [[], ...links.waits];
  const store = registry.store;
  const conversation = store.repos.conversations.conversation(id);
  if (!conversation) return refuse(404, "not_found", "Conversation not found");
  // At Home, the factory of a Foreman that answered there.
  const answered = (slug: string | undefined) => {
    const record = slug && store.repos.factories.factory(slug);
    return record &&
      registry.conversations.answering(conversation).includes(record.id)
      ? record.id
      : undefined;
  };
  // Linked Work Items (#148) name each one's factory, the first too.
  const named =
    draft.linked.length && draft.factory
      ? store.repos.factories.factory(draft.factory)
      : undefined;
  if (draft.linked.length && draft.factory && !named)
    return refuse(409, "policy", `There is no factory ${draft.factory}.`);
  const factoryId =
    named?.id ?? conversation.factory_id ?? answered(draft.factory);
  if (factoryId === undefined)
    return refuse(
      409,
      "policy",
      "At Home, a Work Item is made in the factory of a Foreman that answered there.",
    );
  const factory = registry.byFactoryId(factoryId);
  if (!factory?.record) return refuse(404, "not_found", "Factory not found");
  // Every Work Item's factory, the linked ones' named or this one.
  const planned: { factory: typeof factory; draft: typeof draft }[] = [
    { factory, draft },
  ];
  for (const next of draft.linked) {
    const record = next.factory
      ? store.repos.factories.factory(next.factory)
      : factory.record;
    const owner = record && registry.byFactoryId(record.id);
    if (!owner?.record)
      return refuse(409, "policy", `There is no factory ${next.factory}.`);
    planned.push({ factory: owner, draft: { ...next, linked: [] } });
  }
  // Checked before any is made, so a refused one leaves none behind.
  for (const plan of planned) {
    const options = readNewWorkOptions(
      store,
      plan.factory.definition,
      plan.factory.record?.id ?? factoryId,
    );
    const refusal = !options.ready
      ? `No valid definition is loaded for ${plan.factory.record?.slug}.`
      : plan.draft.repo && !options.repositories.includes(plan.draft.repo)
        ? `${plan.draft.repo} is not a repository of ${plan.factory === factory ? "this factory" : plan.factory.record?.slug}.`
        : null;
    if (refusal) return refuse(409, "policy", refusal);
  }
  const link =
    conversation.factory_id === null
      ? `${registry.config.basePath}/home?conversation=${id}`
      : `${registry.config.basePath}/f/${factory.record.slug}/threads?conversation=${id}`;
  // Read before any is made: what was said, not the Created line.
  const thread = transcript(store, id);
  // Every file of the Conversation goes with each Work Item (#182, Q5).
  const files = store.repos.conversationFiles.ofConversation(id);
  const attached = files.length
    ? `\n\n${files.length === 1 ? "1 file" : `${files.length} files`} attached from the Conversation, read-only in every agent's workspace at \`${ATTACHMENTS_DIR}/\`: ${files.map((f) => `\`${fileName(f.id, f.name)}\``).join(", ")}.`
    : "";
  const made: { id: number; title: string }[] = [];
  /** The Work Item made of the entry at a position. */
  const at = (position: number) => {
    const item = made[position - 1];
    if (!item) throw new Error(`Entry ${position} of the offer was not made.`);
    return item.id;
  };
  for (const [index, plan] of planned.entries()) {
    const options = readNewWorkOptions(
      store,
      plan.factory.definition,
      plan.factory.record?.id ?? factoryId,
    );
    const group = made[0]?.id;
    const result = await createNewWork(
      plan.factory,
      {
        title: plan.draft.title,
        request: `${plan.draft.request}\n\nFrom the Conversation [${conversation.title.replace(/[[\]]/g, "")}](${link}).${attached}`,
        issueUrl: "",
        repo: plan.draft.repo,
        automation: options.defaults.automation,
        budgetUsd: options.defaults.budgetUsd,
        requester: options.defaults.requester,
        spec: plan.draft.spec,
      },
      async () => {
        throw new Error("A Conversation's Work Item imports no issue.");
      },
      {
        conversationId: id,
        waitsFor: (waits[index] ?? []).map(at),
        ...(group !== undefined && { linkGroup: group }),
        transcript: thread,
      },
    );
    if (!result.ok)
      return { ok: false, status: result.status, error: result.error };
    made.push({ id: result.item.id, title: result.item.title });
    // The parts of one offer carry its first Work Item's id (#46).
    if (index === 0 && planned.length > 1)
      store.updateItem(result.item.id, { link_group: result.item.id });
    await copyFiles(
      registry,
      result.item.id,
      files,
      plan.factory.telemetry.log,
    );
  }
  const [first, ...rest] = made;
  if (!first) throw new Error("A draft makes at least one Work Item.");
  store.repos.conversations.addMessage(id, {
    author: "nakara",
    body: [
      `Created #${first.id} ${first.title}`,
      ...rest.map((m, i) => {
        const on = (waits[i + 1] ?? []).map((p) => `#${at(p)}`);
        return `#${m.id} ${m.title}, which ${
          on.length === 0
            ? "starts at once"
            : `waits for ${i === 0 ? "it" : listed(on)}`
        }`;
      }),
    ].join(", and "),
    meta: rest.length
      ? { workItem: first.id, workItems: made.map((m) => m.id) }
      : { workItem: first.id },
  });
  return { ok: true, item: first, items: made };
}

/**
 * Copy a Conversation's files to a Work Item's internal folder (#182): the
 * item keeps them if the Conversation goes. A copy that fails is logged and
 * leaves the item without that file; it never blocks the Work Item.
 */
async function copyFiles(
  registry: Pick<FactoryRegistry, "config" | "store">,
  itemId: number,
  files: readonly ConversationFile[],
  log: Telemetry["log"],
): Promise<void> {
  if (!files.length) return;
  const to = itemFilesDir(internalDir(registry.config.workDir, itemId));
  await mkdir(to, { recursive: true });
  for (const file of files) {
    const name = fileName(file.id, file.name);
    try {
      await copyFile(
        join(filesDir(registry.config.workDir), name),
        join(to, name),
      );
      registry.store.repos.conversationFiles.addToItem(itemId, file);
    } catch (error) {
      log.warn("work_item.file_copy_failed", {
        item_id: itemId,
        file_id: file.id,
        error,
      });
    }
  }
}
