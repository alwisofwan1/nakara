// Delete archived Conversations for good (#237): the rows and the chat state
// in one transaction, then the files on disk. A kv marker, written in that
// transaction, names what is left to remove, so a crash or an error between
// the two is finished later, and only what the Operator confirmed is removed.
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import type { ConversationDeleteRefusal } from "../db/conversations.ts";
import { utcDay } from "../domain/policy.ts";
import {
  boundToChat,
  forgetConversation,
} from "../intake/conversation-keys.ts";
import { fileName, filesDir } from "../runner/attachments.ts";
import type { FactoryRegistry } from "./registry.ts";

export type DeleteRefusal = ConversationDeleteRefusal;

type Registry = Pick<
  FactoryRegistry,
  "store" | "config" | "telemetry" | "conversationHolds"
>;

/** `conversation-delete:<id>`: JSON `{files}`, the names in conversation-files/ still to remove. */
const MARKER = "conversation-delete:";

const RUNNING =
  "A Foreman is still working in this Conversation. Stop it or wait, then delete.";
const FINISHING =
  "Nakara is still finishing work in this Conversation. Try again in a moment.";

export const REFUSALS: Record<Exclude<DeleteRefusal, "busy">, string> = {
  not_found: "Conversation not found",
  not_archived:
    "Only an archived Conversation can be deleted. Archive it first.",
  changed:
    "This Conversation got a new message after you opened this dialog. Close it and look again before you delete.",
};

/** What a delete would remove and leave, for the confirmation. */
export interface DeletePreview {
  /** Every archived Conversation of the scope, without a limit. */
  conversations: {
    id: number;
    title: string;
    lastMessageId: number;
    busy: boolean;
    /** Why a busy one cannot be deleted now, for the Operator; null otherwise. */
    refusal: string | null;
  }[];
  messages: number;
  files: number;
  /** Work Items made from them, which stay. */
  workItems: number;
  /** What their runs that ended this UTC day cost, by factory slug; only above 0. */
  spentToday: { factory: string; usd: number }[];
  /** Any of them is bound to a Slack thread or the Telegram chat. */
  chat: boolean;
}

export function previewDelete(
  registry: Registry,
  scope: { id: number } | { factoryId: number | null },
  now = new Date(),
): DeletePreview {
  const { store, conversationHolds: holds } = registry;
  const archived = store.repos.conversations.archivedIn(scope);
  const ids = archived.map((c) => c.id);
  return {
    conversations: archived.map((c) => {
      const refusal = c.working ? RUNNING : holds.held(c.id) ? FINISHING : null;
      return {
        id: c.id,
        title: c.title,
        lastMessageId: c.last_message_id,
        busy: refusal !== null,
        refusal,
      };
    }),
    ...store.repos.conversations.deleteTotals(ids, utcDay(now).start),
    chat: boundToChat(store, ids),
  };
}

/**
 * Delete one archived Conversation whose newest message is still
 * `lastMessageId`: rows and kv in one transaction, then the disk. Once the
 * rows are gone it has succeeded; what the disk refuses is retried later.
 */
export async function deleteConversation(
  registry: Registry,
  id: number,
  lastMessageId: number,
): Promise<
  { ok: true } | { ok: false; reason: DeleteRefusal; message: string }
> {
  const { store, conversationHolds: holds } = registry;
  const refused = store.repos.conversations.deleteArchived(id, lastMessageId, {
    held: () => holds.held(id),
    before: ({ files, messageIds }) => {
      store.setKv(
        `${MARKER}${id}`,
        JSON.stringify({ files: files.map((f) => fileName(f.id, f.name)) }),
      );
      forgetConversation(store, id, messageIds);
    },
  });
  if (refused)
    return {
      ok: false,
      reason: refused.reason,
      message:
        refused.reason !== "busy"
          ? REFUSALS[refused.reason]
          : refused.working
            ? RUNNING
            : FINISHING,
    };
  registry.telemetry.log.info("conversation.deleted", { conversation_id: id });
  await cleanUp(registry, id);
  return { ok: true };
}

/**
 * Remove what a deleted Conversation left on disk, then its marker. The
 * folders are read from disk, not from its runs: a factory deleted earlier
 * took its runs and left its folder. `factory-<f>` is every Conversation's.
 */
async function cleanUp(registry: Registry, id: number): Promise<boolean> {
  const { store, config } = registry;
  const key = `${MARKER}${id}`;
  try {
    const { files } = JSON.parse(store.getKv(key) ?? '{"files":[]}') as {
      files: string[];
    };
    for (const name of files)
      await rm(join(filesDir(config.workDir), name), { force: true });
    const dir = join(config.workDir, "conversations");
    const own = new RegExp(`^${id}-\\d+$`);
    for (const name of await entries(dir))
      if (own.test(name))
        await rm(join(dir, name), { recursive: true, force: true });
    store.repos.kv.deleteKv(key);
    return true;
  } catch (error) {
    registry.telemetry.log.error("conversation.delete_cleanup_failed", {
      conversation_id: id,
      error,
    });
    return false;
  }
}

/** Finish the disk work of deletes that a crash or an error cut short; returns how many it finished. */
export async function finishDeletes(registry: Registry): Promise<number> {
  let finished = 0;
  for (const key of registry.store.repos.kv.kvKeys(MARKER))
    if (await cleanUp(registry, Number(key.slice(MARKER.length)))) finished++;
  return finished;
}

/**
 * Remove the transcripts of other Conversations that turns left behind
 * (`<c>-<f>/internal/turn-<run>/conversations.json`): a crash, or a version
 * that kept them. Only while no turn runs.
 */
export async function removeStaleIndexes(workDir: string): Promise<void> {
  const dir = join(workDir, "conversations");
  for (const conversation of await entries(dir)) {
    const internal = join(dir, conversation, "internal");
    for (const turn of await entries(internal))
      if (/^turn-\d+$/.test(turn))
        await rm(join(internal, turn, CONVERSATIONS_INDEX), { force: true });
  }
}

/** The file in a turn's folder with the transcripts it may search (#184). */
export const CONVERSATIONS_INDEX = "conversations.json";

/** The names in a folder; none when there is no such folder. */
const entries = async (dir: string): Promise<string[]> =>
  readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });
