import type { ConversationFile } from "./conversation-files.ts";
import { now, Repository, transaction } from "./repository.ts";

/** A read-only talk between the Operator and one or more Foremen (ADR 0007). */
export interface Conversation {
  id: number;
  /** The Factory it belongs to; null for Home. */
  factory_id: number | null;
  title: string;
  created_at: string;
  /** When its last Message arrived. */
  updated_at: string;
  /** Its newest Message; the feeds are ordered by it. */
  last_message_id: number;
  /** Where its title came from (migration 031); only `message` gets an auto-title. */
  title_source: TitleSource;
  /** When it was archived; null while it is in the feed. */
  archived_at: string | null;
  /** The newest Message the Operator has read. */
  read_message_id: number;
}

/**
 * Where a Conversation's title came from: the first line of the first
 * message, Nakara (digest, `/report`, Automation), the chat model, or the
 * Operator's rename.
 */
export type TitleSource = "message" | "given" | "auto" | "operator";

export type ConversationAuthor = "operator" | "foreman" | "nakara";

export interface ConversationMessage {
  id: number;
  conversation_id: number;
  author: ConversationAuthor;
  /** The Factory whose Foreman wrote it; null unless `author` is foreman. */
  factory_id: number | null;
  /** The Conversation Turn that wrote it, if any. */
  run_id: number | null;
  body: string;
  /** JSON of what the message carries beside its text; null when nothing. */
  meta: string | null;
  created_at: string;
}

/** A Conversation in a feed: its newest activity first, with how many replies it has. */
export interface ConversationSummary extends Conversation {
  /** Messages after the first one. */
  reply_count: number;
}

/**
 * Why a Conversation is not deleted (#237): gone, of another feed, back in
 * the feed, answered since, archived anew since, or worked on.
 */
export type ConversationDeleteRefusal =
  | "not_found"
  | "out_of_scope"
  | "not_archived"
  | "changed"
  | "rearchived"
  | "busy";

/** What the Operator saw of a Conversation when they confirmed its delete (#237). */
export interface SeenConversation {
  lastMessageId: number;
  /** Exactly as stored: each archiving has its own. */
  archivedAt: string;
  /** The feed they confirmed (null: Home); left out when they confirmed this one Conversation. */
  factoryId?: number | null;
}

/** A run of any role that is waiting or going in Conversation `c`. */
const WORKING =
  "EXISTS (SELECT 1 FROM runs r WHERE r.conversation_id = c.id AND r.status IN ('queued', 'running'))";

/** What a new Message says and who wrote it. */
export type NewConversationMessage =
  | { author: "operator" | "nakara"; body: string; meta?: unknown }
  | {
      author: "foreman";
      factoryId: number;
      runId: number;
      body: string;
      meta?: unknown;
    };

/** The longest title kept; the first message is cut to it. */
export const TITLE_LENGTH = 120;

/** The first line of `body`, cut to TITLE_LENGTH with an ellipsis. */
export function conversationTitle(body: string): string {
  const line = body.trim().split("\n", 1)[0]?.trim() ?? "";
  return line.length > TITLE_LENGTH
    ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : line;
}

/** Reads and writes Conversations and their Messages. */
export class ConversationRepository extends Repository {
  private changed(id: number): void {
    this.notifier.notify({ type: "conversation", id: String(id) });
    this.notifier.notify({ type: "conversations", id: "global" });
  }

  /**
   * When something is archived now. Never the same twice, nor earlier than
   * the one before, even within a millisecond or when the clock steps back:
   * a delete tells one archiving from the next by it (#237).
   */
  private archiveTime(): string {
    const at = now();
    this.lastArchive =
      at > this.lastArchive
        ? at
        : new Date(Date.parse(this.lastArchive) + 1).toISOString();
    return this.lastArchive;
  }

  private lastArchive = "";

  /** Start a Conversation in a Factory (null: Home) with the Operator's first Message. */
  start(
    factoryId: number | null,
    body: string,
    /** Its title; the first line of the body when omitted. */
    title?: string,
    /**
     * Where `title` came from: Nakara gave it (the default), or it stands in
     * for the first line, as a file's name does for a message of files only
     * (#182), so it still gets an auto-title.
     */
    source: "given" | "message" = "given",
    /** The first message's meta, such as the MCP token it came through (#242). */
    meta?: unknown,
  ): { conversation: Conversation; message: ConversationMessage } {
    const text = body.trim();
    if (!text && title === undefined)
      throw new Error("A Conversation starts with a message.");
    const result = transaction(this.db, () => {
      const at = now();
      const id = this.run(
        "INSERT INTO conversations (factory_id, title, title_source, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        factoryId,
        title === undefined
          ? conversationTitle(text)
          : title.slice(0, TITLE_LENGTH),
        title === undefined ? "message" : source,
        at,
        at,
      );
      const message = this.insertMessage(
        id,
        { author: "operator", body: text, meta },
        at,
      );
      this.touch(id, message, at);
      // The Operator has read their own first message (#183).
      this.run(
        "UPDATE conversations SET read_message_id = ? WHERE id = ?",
        message.id,
        id,
      );
      // biome-ignore lint/style/noNonNullAssertion: Inserted just above in this transaction.
      return { conversation: this.conversation(id)!, message };
    });
    this.changed(result.conversation.id);
    return result;
  }

  conversation(id: number): Conversation | undefined {
    return this.get<Conversation>(
      "SELECT * FROM conversations WHERE id = ?",
      id,
    );
  }

  /**
   * Set a Conversation's title. An auto-title lands only while the title is
   * still the first message's, so a rename made during the title run wins.
   * Returns whether the title changed hands.
   */
  setTitle(
    id: number,
    title: string,
    source: Exclude<TitleSource, "message">,
  ): boolean {
    const { changes } = this.db
      .prepare(
        `UPDATE conversations SET title = ?, title_source = ?
         WHERE id = ?${source === "auto" ? " AND title_source = 'message'" : ""}`,
      )
      .run(title, source, id);
    if (changes) this.changed(id);
    return changes > 0;
  }

  /** Add a Message and move the Conversation to the top of its feed. */
  addMessage(
    conversationId: number,
    message: NewConversationMessage,
  ): ConversationMessage {
    const added = transaction(this.db, () => {
      const at = now();
      const row = this.insertMessage(conversationId, message, at);
      this.touch(conversationId, row, at);
      // The Operator writing in an archived Conversation brings it back
      // (#183, Q7), and has read everything up to their own message.
      if (message.author === "operator")
        this.run(
          "UPDATE conversations SET archived_at = NULL, read_message_id = ? WHERE id = ?",
          row.id,
          conversationId,
        );
      return row;
    });
    this.changed(conversationId);
    return added;
  }

  /** Start a Conversation with a post by Nakara, such as the daily digest (#146). */
  post(
    factoryId: number | null,
    title: string,
    message: { body: string; meta?: unknown },
  ): { conversation: Conversation; message: ConversationMessage } {
    const result = transaction(this.db, () => {
      const at = now();
      const id = this.run(
        "INSERT INTO conversations (factory_id, title, title_source, created_at, updated_at) VALUES (?, ?, 'given', ?, ?)",
        factoryId,
        title,
        at,
        at,
      );
      const row = this.insertMessage(id, { author: "nakara", ...message }, at);
      this.touch(id, row, at);
      // biome-ignore lint/style/noNonNullAssertion: Inserted just above in this transaction.
      return { conversation: this.conversation(id)!, message: row };
    });
    this.changed(result.conversation.id);
    return result;
  }

  /**
   * The report card of each of these Conversations that began with
   * `/report` or with Nakara's report, such as the daily digest (#146):
   * the meta of its first `nakara` Message.
   */
  reportsOf(ids: readonly number[]): Map<number, unknown> {
    const reports = new Map<number, unknown>();
    if (!ids.length) return reports;
    for (const row of this.all<{ conversation_id: number; meta: string }>(
      `SELECT m.conversation_id, m.meta FROM conversation_messages m
       WHERE m.conversation_id IN (SELECT value FROM json_each(?))
         AND m.id = (SELECT MIN(n.id) FROM conversation_messages n
                     WHERE n.conversation_id = m.conversation_id AND n.author = 'nakara')
         AND (SELECT CASE WHEN f.author = 'nakara' THEN 1 ELSE f.body = '/report' END
              FROM conversation_messages f
              WHERE f.conversation_id = m.conversation_id ORDER BY f.id LIMIT 1)
         AND m.meta IS NOT NULL`,
      JSON.stringify(ids),
    ))
      reports.set(row.conversation_id, JSON.parse(row.meta).report ?? null);
    return reports;
  }

  /**
   * Which of these Conversations have an offer waiting (#183): the newest
   * Foreman answer that offers a Work Item came after the newest Work Item
   * made from the Conversation, or none was made.
   */
  offersWaiting(ids: readonly number[]): Set<number> {
    if (!ids.length) return new Set();
    return new Set(
      this.all<{ conversation_id: number }>(
        `SELECT o.conversation_id FROM (
           SELECT conversation_id, MAX(created_at) AS at FROM conversation_messages
           WHERE author = 'foreman' AND conversation_id IN (SELECT value FROM json_each(?))
             AND json_valid(meta) AND json_extract(meta, '$.offer.title') IS NOT NULL
           GROUP BY conversation_id) o
         WHERE o.at > COALESCE(
           (SELECT MAX(w.created_at) FROM work_items w WHERE w.conversation_id = o.conversation_id),
           '')`,
        JSON.stringify(ids),
      ).map((r) => r.conversation_id),
    );
  }

  /** A Conversation's Messages in order, after a cursor when given. */
  messages(conversationId: number, afterId = 0): ConversationMessage[] {
    return this.all<ConversationMessage>(
      "SELECT * FROM conversation_messages WHERE conversation_id = ? AND id > ? ORDER BY id",
      conversationId,
      afterId,
    );
  }

  /** The factories whose Foreman answered in each Conversation, in order of first answer. */
  foremenOf(ids: readonly number[]): Map<number, number[]> {
    const foremen = new Map<number, number[]>();
    if (!ids.length) return foremen;
    for (const row of this.all<{ conversation_id: number; factory_id: number }>(
      `SELECT conversation_id, factory_id FROM conversation_messages
       WHERE author = 'foreman' AND conversation_id IN (SELECT value FROM json_each(?))
       GROUP BY conversation_id, factory_id ORDER BY MIN(id)`,
      JSON.stringify(ids),
    ))
      foremen.set(row.conversation_id, [
        ...(foremen.get(row.conversation_id) ?? []),
        row.factory_id,
      ]);
    return foremen;
  }

  /** Messages by id, for the last message of each Conversation in a feed. */
  messagesById(ids: readonly number[]): Map<number, ConversationMessage> {
    if (!ids.length) return new Map();
    const rows = this.all<ConversationMessage>(
      "SELECT * FROM conversation_messages WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids),
    );
    return new Map(rows.map((m) => [m.id, m]));
  }

  /**
   * A feed: the Conversations of a Factory (null: Home), newest activity
   * first, `limit` at most, each with its reply count.
   */
  feed(
    factoryId: number | null,
    limit = 100,
    { archived = false }: { archived?: boolean } = {},
  ): ConversationSummary[] {
    // The feed holds what is not archived; the Archived filter, newest archive first (#183).
    return this.all<ConversationSummary>(
      `SELECT c.*, (SELECT COUNT(*) - 1 FROM conversation_messages m WHERE m.conversation_id = c.id) AS reply_count
       FROM conversations c WHERE c.factory_id IS ? AND ${
         archived
           ? "c.archived_at IS NOT NULL ORDER BY c.archived_at DESC, c.id DESC"
           : "c.archived_at IS NULL ORDER BY c.last_message_id DESC"
       } LIMIT ?`,
      factoryId,
      limit,
    );
  }

  /**
   * The feed's Conversations by when they began, newest first (#234): not
   * archived, `limit` at most, those that began before `before` (at the same
   * time, a lower id), each with its reply count.
   */
  timeline(
    factoryId: number | null,
    before: { at: string; id: number } | null,
    limit: number,
  ): ConversationSummary[] {
    return this.all<ConversationSummary>(
      `SELECT c.*, (SELECT COUNT(*) - 1 FROM conversation_messages m WHERE m.conversation_id = c.id) AS reply_count
       FROM conversations c WHERE c.factory_id IS ? AND c.archived_at IS NULL
         AND (? IS NULL OR c.created_at < ? OR (c.created_at = ? AND c.id < ?))
       ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
      factoryId,
      before?.at ?? null,
      before?.at ?? null,
      before?.at ?? null,
      before?.id ?? 0,
      limit,
    );
  }

  /** How many Conversations a feed holds, not archived (#234). */
  feedCount(factoryId: number | null): number {
    return (
      this.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM conversations WHERE factory_id IS ? AND archived_at IS NULL",
        factoryId,
      )?.n ?? 0
    );
  }

  /** Whether a factory's Foreman has answered in a Conversation (#184). */
  answeredBy(conversationId: number, factoryId: number): boolean {
    return (
      this.get<{ one: number }>(
        `SELECT 1 AS one FROM conversation_messages
         WHERE conversation_id = ? AND author = 'foreman' AND factory_id = ? LIMIT 1`,
        conversationId,
        factoryId,
      ) !== undefined
    );
  }

  /**
   * The Conversations a Foreman may read from a turn (#184, Q1), newest
   * activity first, archived ones too: at Home (`factoryId` null) every one;
   * in a factory, its own and the Home ones its Foreman answered in. Never
   * `except`, the turn's own.
   */
  readable(
    factoryId: number | null,
    except: number,
    limit = 300,
  ): (Conversation & { work_items: string | null })[] {
    return this.all<Conversation & { work_items: string | null }>(
      `SELECT c.*, (SELECT json_group_array(w.id) FROM work_items w WHERE w.conversation_id = c.id) AS work_items
       FROM conversations c
       WHERE c.id != ? AND (
         ? IS NULL OR c.factory_id = ? OR (c.factory_id IS NULL AND EXISTS (
           SELECT 1 FROM conversation_messages m
           WHERE m.conversation_id = c.id AND m.author = 'foreman' AND m.factory_id = ?)))
       ORDER BY c.last_message_id DESC LIMIT ?`,
      except,
      factoryId,
      factoryId,
      factoryId,
      limit,
    );
  }

  /**
   * The Operator has read a Conversation up to `messageId` (#183): the mark
   * only moves forward and never past the last message. Returns whether it moved.
   */
  markRead(id: number, messageId: number): boolean {
    const { changes } = this.db
      .prepare(
        `UPDATE conversations SET read_message_id = MIN(last_message_id, MAX(read_message_id, ?))
         WHERE id = ? AND read_message_id < MIN(last_message_id, ?)`,
      )
      .run(messageId, id, messageId);
    if (changes) this.changed(id);
    return changes > 0;
  }

  /** How many messages from the Foreman or Nakara each of these Conversations has past its read mark (#183). */
  unreadCounts(ids: readonly number[]): Map<number, number> {
    if (!ids.length) return new Map();
    return new Map(
      this.all<{ id: number; n: number }>(
        `SELECT c.id, COUNT(m.id) AS n FROM conversations c
         JOIN conversation_messages m ON m.conversation_id = c.id
           AND m.id > c.read_message_id AND m.author != 'operator'
         WHERE c.id IN (SELECT value FROM json_each(?))
         GROUP BY c.id`,
        JSON.stringify(ids),
      ).map((r) => [r.id, r.n]),
    );
  }

  /**
   * How many unread Conversations each factory has, and Home (factory null);
   * archived ones never count (#183). Only those with any are listed.
   */
  unreadByFactory(): { factory_id: number | null; conversations: number }[] {
    return this.all<{ factory_id: number | null; conversations: number }>(
      `SELECT c.factory_id, COUNT(*) AS conversations FROM conversations c
       WHERE c.archived_at IS NULL AND EXISTS (
         SELECT 1 FROM conversation_messages m
         WHERE m.conversation_id = c.id AND m.id > c.read_message_id AND m.author != 'operator')
       GROUP BY c.factory_id`,
    );
  }

  /** Archive a Conversation (#183): it leaves the feed. Returns whether it changed. */
  archive(id: number): boolean {
    const { changes } = this.db
      .prepare(
        "UPDATE conversations SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
      )
      .run(this.archiveTime(), id);
    if (changes) this.changed(id);
    return changes > 0;
  }

  /** Bring an archived Conversation back to the feed. Returns whether it changed. */
  unarchive(id: number): boolean {
    const { changes } = this.db
      .prepare(
        "UPDATE conversations SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL",
      )
      .run(id);
    if (changes) this.changed(id);
    return changes > 0;
  }

  /**
   * Archive every idle Conversation (#183): not archived, its last message
   * before `before`, no Work Item made from it, no answer that ever offered
   * one (Q6), and no turn queued or running. Returns the ids it archived.
   */
  archiveIdle(before: string): number[] {
    const ids = transaction(this.db, () => {
      const rows = this.all<{ id: number }>(
        `SELECT c.id FROM conversations c
         JOIN conversation_messages last ON last.id = c.last_message_id
         WHERE c.archived_at IS NULL AND last.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.conversation_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM conversation_messages m
                           WHERE m.conversation_id = c.id AND m.author = 'foreman'
                             AND json_valid(m.meta) AND json_extract(m.meta, '$.offer.title') IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM runs r
                           WHERE r.conversation_id = c.id AND r.status IN ('queued', 'running'))`,
        before,
      );
      const at = this.archiveTime();
      for (const { id } of rows)
        this.run(
          "UPDATE conversations SET archived_at = ? WHERE id = ?",
          at,
          id,
        );
      return rows.map((r) => r.id);
    });
    for (const id of ids) this.changed(id);
    return ids;
  }

  /**
   * Conversations whose title holds `q`, case ignored, in every factory and
   * Home, archived ones included; the newest activity first (#183, for ⌘K).
   */
  search(q: string, limit = 20): Conversation[] {
    const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`);
    return this.all<Conversation>(
      `SELECT * FROM conversations WHERE title LIKE '%' || ? || '%' ESCAPE '\\'
       ORDER BY last_message_id DESC LIMIT ?`,
      escaped,
      limit,
    );
  }

  /** Every archived Conversation of a feed (factory null: Home), or the one with this id if archived; no limit (#237). */
  archivedIn(
    scope: { id: number } | { factoryId: number | null },
  ): (Conversation & { archived_at: string; working: number })[] {
    return this.all<Conversation & { archived_at: string; working: number }>(
      `SELECT c.*, ${WORKING} AS working FROM conversations c
       WHERE c.archived_at IS NOT NULL AND ${"id" in scope ? "c.id = ?" : "c.factory_id IS ?"}
       ORDER BY c.archived_at DESC, c.id DESC`,
      "id" in scope ? scope.id : scope.factoryId,
    );
  }

  /** What these Conversations hold, and what their runs that ended at or after `since` cost each factory (#237). */
  deleteTotals(
    ids: readonly number[],
    since: string,
  ): {
    messages: number;
    files: number;
    workItems: number;
    spentToday: { factory: string; usd: number }[];
  } {
    const list = JSON.stringify(ids);
    const count = (table: string) =>
      this.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${table}
         WHERE conversation_id IN (SELECT value FROM json_each(?))`,
        list,
      )?.n ?? 0;
    return {
      messages: count("conversation_messages"),
      files: count("conversation_files"),
      workItems: count("work_items"),
      spentToday: this.all<{ factory: string; usd: number }>(
        `SELECT f.slug AS factory, SUM(r.cost_usd) AS usd FROM runs r
         JOIN factories f ON f.id = r.factory_id
         WHERE r.conversation_id IN (SELECT value FROM json_each(?)) AND r.ended_at >= ?
         GROUP BY f.id HAVING SUM(r.cost_usd) > 0 ORDER BY f.id`,
        list,
        since,
      ),
    };
  }

  /**
   * Delete an archived Conversation for good (#237): its files' rows, its
   * messages and its runs; the Work Items made from it stay, without the
   * link. Checked and written in one transaction: refused unless it is as
   * `seen`, by its feed, its archiving and its newest message, and no run or
   * `held` work is left in it. `before` runs in that transaction while the
   * rows still exist; when it throws, nothing is deleted.
   */
  deleteArchived(
    id: number,
    seen: SeenConversation,
    hooks: {
      held(): boolean;
      before(rows: {
        files: ConversationFile[];
        messageIds: number[];
        /** The sessions its claude and qwen runs recorded. */
        sessions: string[];
      }): void;
    },
  ): { reason: ConversationDeleteRefusal; working: boolean } | undefined {
    const refused = transaction(this.db, () => {
      const c = this.get<Conversation & { working: number }>(
        `SELECT c.*, ${WORKING} AS working FROM conversations c WHERE c.id = ?`,
        id,
      );
      const refuse = (reason: ConversationDeleteRefusal) => ({
        reason,
        working: Boolean(c?.working),
      });
      if (!c) return refuse("not_found");
      if (seen.factoryId !== undefined && c.factory_id !== seen.factoryId)
        return refuse("out_of_scope");
      if (c.archived_at === null) return refuse("not_archived");
      if (c.last_message_id !== seen.lastMessageId) return refuse("changed");
      if (c.archived_at !== seen.archivedAt) return refuse("rearchived");
      if (c.working || hooks.held()) return refuse("busy");
      hooks.before({
        files: this.all<ConversationFile>(
          "SELECT * FROM conversation_files WHERE conversation_id = ? ORDER BY id",
          id,
        ),
        messageIds: this.all<{ id: number }>(
          "SELECT id FROM conversation_messages WHERE conversation_id = ?",
          id,
        ).map((m) => m.id),
        sessions: this.all<{ session_id: string }>(
          `SELECT DISTINCT session_id FROM runs WHERE conversation_id = ?
             AND harness IN ('claude', 'qwen') AND session_id IS NOT NULL`,
          id,
        ).map((r) => r.session_id),
      });
      // Children first: files name messages, and messages name runs.
      for (const table of [
        "conversation_files",
        "conversation_messages",
        "runs",
      ])
        this.run(`DELETE FROM ${table} WHERE conversation_id = ?`, id);
      this.run(
        "UPDATE work_items SET conversation_id = NULL WHERE conversation_id = ?",
        id,
      );
      this.run("DELETE FROM conversations WHERE id = ?", id);
      return undefined;
    });
    if (refused) return refused;
    this.changed(id);
    for (const type of ["runs", "items", "status"] as const)
      this.notifier.notify({ type, id: "global" });
    return undefined;
  }

  private touch(id: number, message: ConversationMessage, at: string): void {
    this.run(
      "UPDATE conversations SET updated_at = ?, last_message_id = ? WHERE id = ?",
      at,
      message.id,
      id,
    );
  }

  private insertMessage(
    conversationId: number,
    message: NewConversationMessage,
    at: string,
  ): ConversationMessage {
    const foreman = message.author === "foreman" ? message : undefined;
    const id = this.run(
      `INSERT INTO conversation_messages (conversation_id, author, factory_id, run_id, body, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      conversationId,
      message.author,
      foreman?.factoryId ?? null,
      foreman?.runId ?? null,
      message.body,
      message.meta === undefined ? null : JSON.stringify(message.meta),
      at,
    );
    // biome-ignore lint/style/noNonNullAssertion: Inserted just above.
    return this.get<ConversationMessage>(
      "SELECT * FROM conversation_messages WHERE id = ?",
      id,
    )!;
  }
}
