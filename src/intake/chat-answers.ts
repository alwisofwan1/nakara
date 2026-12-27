// What every chat bridge (Telegram, Slack) does with a Conversation (#179):
// follow the Foreman's answer as it streams, and make the Work Items an
// answer offers through the web thread's own path. Each bridge only says how
// its chat shows a message.
import { CONVERSATION_REF } from "../domain/conversation-refs.ts";
import type { Streaming } from "../orchestrator/conversation-live.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { Throttle } from "../orchestrator/throttle.ts";
import {
  discardPending,
  FILE_MAX_BYTES,
  FILES_PER_MESSAGE,
  storePending,
} from "../runner/attachments.ts";
import type { WorkItemOffer } from "../mcp/types.ts";
import { actionsOf } from "../orchestrator/offered-actions.ts";
import {
  type MadeWorkItems,
  makeConversationWorkItems,
  type WorkRegistry,
} from "../web/conversation-work.ts";

/** Said for a voice note, video or audio (#182: out of scope). */
export const MEDIA_UNSUPPORTED =
  "Voice notes, video and audio are not supported: send text, images or text files.";

/** A file a chat message carries: its name, its size when the chat says it, and how to fetch it. */
export interface ChatFile {
  name: string;
  size?: number;
  fetch: () => Promise<Uint8Array>;
}

/** A download that failed for a reason the Operator can act on, said as is. */
export class ChatFileError extends Error {}

/**
 * Download and keep a chat message's files (#182), pending until the
 * message is posted with them; a file that cannot be read is named with its
 * reason, and the rest go on.
 */
export async function keepChatFiles(
  registry: Pick<FactoryRegistry, "store" | "config">,
  source: "slack" | "telegram",
  files: readonly ChatFile[],
): Promise<{ files: { id: number; name: string }[]; refusals: string[] }> {
  const kept: { id: number; name: string }[] = [];
  const refusals: string[] = [];
  for (const [index, file] of files.entries()) {
    if (index >= FILES_PER_MESSAGE) {
      refusals.push(
        `${file.name}: a message carries at most ${FILES_PER_MESSAGE} files.`,
      );
      continue;
    }
    if ((file.size ?? 0) > FILE_MAX_BYTES) {
      refusals.push(
        `${file.name}: it is larger than ${FILE_MAX_BYTES / 1024 / 1024} MB.`,
      );
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await file.fetch();
    } catch (error) {
      refusals.push(
        `${file.name}: ${error instanceof ChatFileError ? error.message : "it could not be downloaded."}`,
      );
      continue;
    }
    const stored = await storePending(registry.store, registry.config.workDir, {
      name: file.name,
      bytes,
      source,
    });
    if ("refused" in stored) refusals.push(stored.refused);
    else kept.push({ id: stored.id, name: stored.name });
  }
  return { files: kept, refusals };
}

/** Remove the files kept for a message that is not posted after all (#237). */
export const discardFiles = (
  registry: Pick<FactoryRegistry, "store" | "config">,
  files: readonly { id: number }[],
): Promise<void> =>
  discardPending(
    registry.store,
    registry.config.workDir,
    files.map((f) => f.id),
  );

/** The chat's line for files it did not read, or null. */
export const refusedFiles = (refusals: readonly string[]) =>
  refusals.length
    ? `Not attached:\n${refusals.map((r) => `• ${r}`).join("\n")}`
    : null;

/**
 * `c#12` in an answer as a link to the Conversation's page (#184), so a chat
 * reaches it; code is left as written, and nothing changes without a public URL.
 */
export function withRefLinks(markdown: string, publicUrl?: string): string {
  if (!publicUrl) return markdown;
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(
            CONVERSATION_REF,
            (ref: string, id: string) => `[${ref}](${publicUrl}/c/${id})`,
          ),
    )
    .join("");
}

/** Chats limit how often one message is edited: an answer streams at most this often. */
export const EDIT_MS = 1500;

/**
 * Follow the Foreman's answers as they stream: `edit` with the latest of an
 * answer at most every EDIT_MS, the pending one at its end, then `ended`
 * (the stored answer is in by then). Returns the unfollow.
 */
export function followAnswers(
  live: FactoryRegistry["conversationLive"],
  on: {
    /** Show what is written so far; false when the chat holds no message for it. */
    edit(streaming: Streaming): boolean | Promise<unknown>;
    ended(conversationId: number): void;
  },
): () => void {
  const edits = new Map<number, { throttle: Throttle; latest: Streaming }>();
  const onDelta = (streaming: Streaming) => {
    let edit = edits.get(streaming.conversationId);
    if (!edit) {
      const created = {
        latest: streaming,
        throttle: new Throttle(() => void on.edit(created.latest), EDIT_MS),
      };
      edit = created;
      edits.set(streaming.conversationId, created);
    }
    edit.latest = streaming;
    edit.throttle.call();
  };
  const onEnd = ({ conversationId }: { conversationId: number }) => {
    // What is pending goes out; the answer, stored in the same tick, right after.
    edits.get(conversationId)?.throttle.flush();
    edits.delete(conversationId);
    setImmediate(() => on.ended(conversationId));
  };
  live.on("delta", onDelta);
  live.on("end", onEnd);
  return () => {
    live.off("delta", onDelta);
    live.off("end", onEnd);
  };
}

/** The offer an answer carries, if it carries one. */
export function offerOf(meta: string | null): WorkItemOffer | undefined {
  return (JSON.parse(meta ?? "{}") as { offer?: WorkItemOffer }).offer;
}

/**
 * A message as a chat shows it: an answer that offers actions also says where
 * they are done, for a chat shows no card of what each one touches.
 */
export function chatBody(
  m: { conversation_id: number; body: string; meta: string | null },
  publicUrl?: string,
): string {
  const actions = actionsOf(m.meta).length;
  if (!actions) return m.body;
  const ref = `c#${m.conversation_id}`;
  return `${m.body.trimEnd()}\n\nOffered: ${actions} action${actions === 1 ? "" : "s"}. Look and decide in Nakara: ${publicUrl ? `${publicUrl}/c/${m.conversation_id}` : ref}`;
}

/** What Make it a Work Item says on its button. */
export function offerLabel(offer: WorkItemOffer): string {
  const linked = offer.waiting?.length ?? 0;
  return linked
    ? `Make them Work Items (${linked + 1}, linked)`
    : "Make it a Work Item";
}

/**
 * Make it a Work Item, pressed on the answer `messageId`: the Work Items its
 * offer drafts, as the Foreman drafted them, through the web thread's path.
 */
export async function makeOfferedWorkItems(
  registry: WorkRegistry,
  messageId: number,
): Promise<MadeWorkItems> {
  const store = registry.store;
  const message = store.repos.conversations
    .messagesById([messageId])
    .get(messageId);
  const offer = offerOf(message?.meta ?? null);
  if (!message || !offer)
    return {
      ok: false,
      status: 404,
      error: { code: "not_found", message: "That answer offers no Work Item." },
    };
  const conversation = store.repos.conversations.conversation(
    message.conversation_id,
  );
  // At Home, made in the answering Foreman's factory; a linked offer names each one's.
  const answeredIn =
    conversation?.factory_id === null && message.factory_id !== null
      ? store.repos.factories
          .factories()
          .find((f) => f.id === message.factory_id)?.slug
      : undefined;
  const draft = (e: Omit<WorkItemOffer, "waiting">) => ({
    title: e.title,
    request: e.summary,
    repo: e.repository,
    spec: e.spec ?? false,
    ...(e.factory && { factory: e.factory }),
  });
  return makeConversationWorkItems(registry, message.conversation_id, {
    ...draft(offer),
    ...(offer.waiting?.length && offer.factory
      ? { factory: offer.factory }
      : answeredIn
        ? { factory: answeredIn }
        : {}),
    linked: (offer.waiting ?? []).map((e) => ({
      ...draft(e),
      ...(e.waitsFor && { waitsFor: e.waitsFor }),
    })),
  });
}

/** Stop the turns answering in a Conversation, as the web's Stop does; how many stopped. */
export function stopAnswering(
  registry: Pick<FactoryRegistry, "store" | "byFactoryId">,
  conversationId: number,
): number {
  return registry.store.repos.runs
    .conversationTurns(conversationId)
    .filter((t) => t.status === "queued" || t.status === "running")
    .filter((t) => registry.byFactoryId(t.factory_id)?.stopRun(t.id).ok).length;
}
