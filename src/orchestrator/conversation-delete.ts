// Delete archived Conversations for good (#237): the rows and the chat state
// in one transaction, then the files on disk. A kv marker, written in that
// transaction, names what is left to remove, so a crash or an error between
// the two is finished later, and only what the Operator confirmed is removed.
import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import type {
  ConversationDeleteRefusal,
  SeenConversation,
} from "../db/conversations.ts";
import { utcDay } from "../domain/policy.ts";
import {
  folder,
  removeHostSessions,
  SESSION_ID,
} from "../harness/claude-sessions.ts";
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

/** `conversation-delete:<id>`: a Leftover as JSON, still to remove from the disk. */
const MARKER = "conversation-delete:";
const MARKER_KEY = /^conversation-delete:([1-9]\d{0,14})$/;

/** What a delete still has to remove; anything else in a marker is refused whole. */
const Leftover = z.strictObject({
  /** Names in conversation-files/, `<file id>-<name>`: never a path. */
  // biome-ignore lint/suspicious/noControlCharactersInRegex: A NUL is what is refused.
  files: z.array(z.string().regex(/^[1-9]\d{0,14}-[^/\\\u0000]+$/)),
  /**
   * The Claude sessions its runs recorded and no other run names. A run does
   * not record whether it ran on the host; a sandboxed one's session is not
   * in the host's store, so there is nothing of it to remove.
   */
  sessions: z.array(z.string().regex(SESSION_ID)),
});

const RUNNING =
  "A Foreman is still working in this Conversation. Stop it or wait, then delete.";
const FINISHING =
  "Nakara is still finishing work in this Conversation. Try again in a moment.";

export const REFUSALS: Record<Exclude<DeleteRefusal, "busy">, string> = {
  not_found: "Conversation not found",
  out_of_scope: "This Conversation is not in the archive you confirmed.",
  not_archived:
    "Only an archived Conversation can be deleted. Archive it first.",
  changed:
    "This Conversation got a new message after you opened this dialog. Close it and look again before you delete.",
  rearchived:
    "This Conversation was brought back and archived again after you opened this dialog. Close it and look again before you delete.",
};

/** What a delete would remove and leave, for the confirmation; the totals leave the busy ones out, as the delete does. */
export interface DeletePreview {
  /** Every archived Conversation of the scope, without a limit. */
  conversations: {
    id: number;
    title: string;
    lastMessageId: number;
    /** With `lastMessageId`, sent back to delete it: what the Operator saw. */
    archivedAt: string;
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
  const conversations = store.repos.conversations.archivedIn(scope).map((c) => {
    const refusal = c.working ? RUNNING : holds.held(c.id) ? FINISHING : null;
    return {
      id: c.id,
      title: c.title,
      lastMessageId: c.last_message_id,
      archivedAt: c.archived_at,
      busy: refusal !== null,
      refusal,
    };
  });
  const ids = conversations.filter((c) => !c.busy).map((c) => c.id);
  return {
    conversations,
    ...store.repos.conversations.deleteTotals(ids, utcDay(now).start),
    chat: boundToChat(store, ids),
  };
}

/**
 * Delete one archived Conversation that is still as the Operator saw it: rows
 * and kv in one transaction, then the disk. Once the rows are gone it has
 * succeeded; what the disk refuses is retried later.
 */
export async function deleteConversation(
  registry: Registry,
  id: number,
  seen: SeenConversation,
): Promise<
  { ok: true } | { ok: false; reason: DeleteRefusal; message: string }
> {
  const { store, conversationHolds: holds } = registry;
  const refused = store.repos.conversations.deleteArchived(id, seen, {
    held: () => holds.held(id),
    before: ({ files, messageIds, sessions }) => {
      const inUse = store.repos.runs.sessionsInUse(sessions, id);
      store.setKv(
        `${MARKER}${id}`,
        JSON.stringify({
          files: files.map((f) => fileName(f.id, f.name)),
          sessions: sessions.filter((s) => SESSION_ID.test(s) && !inUse.has(s)),
        } satisfies z.infer<typeof Leftover>),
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
  await cleanUp(registry, `${MARKER}${id}`);
  return { ok: true };
}

/**
 * What a marker says to remove. Throws, so nothing is removed and the marker
 * stays for the Operator to look at, unless it is one a delete writes and
 * what it names is gone from the database.
 */
function readMarker({ store }: Registry, key: string) {
  const id = Number(MARKER_KEY.exec(key)?.[1]);
  if (!id) throw new Error("The marker names no Conversation.");
  const left = Leftover.parse(JSON.parse(store.getKv(key) ?? ""));
  if (store.repos.conversations.conversation(id))
    throw new Error("The Conversation still exists.");
  const files = left.files.map((name) => Number.parseInt(name, 10));
  if (store.repos.conversationFiles.unknown(files).length < files.length)
    throw new Error("A file it names still belongs to something.");
  return { id, ...left };
}

/**
 * Remove what a deleted Conversation left on disk, then its marker. The
 * folders are read from disk, not from its runs: a factory deleted earlier
 * took its runs and left its folder. `factory-<f>` is every Conversation's.
 */
async function cleanUp(registry: Registry, key: string): Promise<boolean> {
  const { store, config } = registry;
  try {
    const { id, files, sessions } = readMarker(registry, key);
    for (const name of files)
      await rm(join(filesDir(config.workDir), name), { force: true });
    // Asked again: since the delete, a run elsewhere may have taken one up.
    const inUse = store.repos.runs.sessionsInUse(sessions);
    await removeHostSessions(sessions.filter((s) => !inUse.has(s)));
    const dir = join(config.workDir, "conversations");
    const own = new RegExp(`^${id}-\\d+$`);
    // rm removes a link itself, never what it points at.
    for (const { name } of await folder(dir))
      if (own.test(name))
        await rm(join(dir, name), { recursive: true, force: true });
    store.repos.kv.deleteKv(key);
    return true;
  } catch (error) {
    registry.telemetry.log.error("conversation.delete_cleanup_failed", {
      marker: key,
      error,
    });
    return false;
  }
}

/** Finish the disk work of deletes that a crash or an error cut short; returns how many it finished. */
export async function finishDeletes(registry: Registry): Promise<number> {
  let finished = 0;
  for (const key of registry.store.repos.kv.kvKeys(MARKER))
    if (await cleanUp(registry, key)) finished++;
  return finished;
}

/**
 * Remove the transcripts of other Conversations that turns left behind
 * (`<c>-<f>/internal/turn-<run>/conversations.json`): a crash, or a version
 * that kept them. Only while no turn runs. Links are not followed.
 */
export async function removeStaleIndexes(workDir: string): Promise<void> {
  const dir = join(workDir, "conversations");
  for (const conversation of await folder(dir)) {
    if (!conversation.isDirectory() || !/^\d+-\d+$/.test(conversation.name))
      continue;
    const internal = join(dir, conversation.name, "internal");
    const found = await lstat(internal).catch(() => undefined);
    if (!found?.isDirectory()) continue;
    for (const turn of await folder(internal))
      if (turn.isDirectory() && /^turn-\d+$/.test(turn.name))
        await rm(join(internal, turn.name, CONVERSATIONS_INDEX), {
          force: true,
        });
  }
}

/** The file in a turn's folder with the transcripts it may search (#184). */
export const CONVERSATIONS_INDEX = "conversations.json";
