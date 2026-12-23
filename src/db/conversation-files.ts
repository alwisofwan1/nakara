import { now, Repository } from "./repository.ts";
import type { FileKind } from "../runner/attachments.ts";

/** A file attached to a Conversation message (#182); pending until a message names it. */
export interface ConversationFile {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  name: string;
  kind: FileKind;
  mime: string;
  bytes: number;
  sha256: string;
  source: "web" | "slack" | "telegram";
  created_at: string;
}

/** A Work Item's copy of a Conversation's file (#182, slice 3). */
export interface WorkItemFile {
  item_id: number;
  file_id: number;
  name: string;
  kind: FileKind;
  mime: string;
  bytes: number;
}

export class ConversationFileRepository extends Repository {
  /** Record a file whose bytes are written; it waits for a message. */
  addPending(
    file: Pick<
      ConversationFile,
      "name" | "kind" | "mime" | "bytes" | "sha256" | "source"
    >,
  ): ConversationFile {
    const id = this.run(
      `INSERT INTO conversation_files (name, kind, mime, bytes, sha256, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      file.name,
      file.kind,
      file.mime,
      file.bytes,
      file.sha256,
      file.source,
      now(),
    );
    // biome-ignore lint/style/noNonNullAssertion: Inserted just above.
    return this.file(id)!;
  }

  file(id: number): ConversationFile | undefined {
    return this.get<ConversationFile>(
      "SELECT * FROM conversation_files WHERE id = ?",
      id,
    );
  }

  /** Which of these ids are pending files, in the order given. */
  pending(ids: readonly number[]): number[] {
    const found = new Set(
      this.all<{ id: number }>(
        `SELECT id FROM conversation_files
         WHERE id IN (SELECT value FROM json_each(?)) AND message_id IS NULL`,
        JSON.stringify(ids),
      ).map((r) => r.id),
    );
    return ids.filter((id) => found.has(id));
  }

  /**
   * Attach pending files to a message, in its transaction. Throws unless
   * every id is pending, so a file is never attached twice.
   */
  attach(
    ids: readonly number[],
    conversationId: number,
    messageId: number,
  ): void {
    if (!ids.length) return;
    const { changes } = this.db
      .prepare(
        `UPDATE conversation_files SET conversation_id = ?, message_id = ?
         WHERE id IN (SELECT value FROM json_each(?)) AND message_id IS NULL`,
      )
      .run(conversationId, messageId, JSON.stringify([...new Set(ids)]));
    if (changes !== new Set(ids).size)
      throw new Error("A file is no longer waiting to be sent.");
  }

  /** The files of these messages, by message, in the order they came. */
  ofMessages(ids: readonly number[]): Map<number, ConversationFile[]> {
    const files = new Map<number, ConversationFile[]>();
    if (!ids.length) return files;
    // biome-ignore lint/style/noNonNullAssertion: Only attached files are selected.
    for (const file of this.all<ConversationFile>(
      `SELECT * FROM conversation_files
       WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      JSON.stringify(ids),
    ))
      files.set(file.message_id!, [
        ...(files.get(file.message_id!) ?? []),
        file,
      ]);
    return files;
  }

  /** Every file of a Conversation, oldest first. */
  ofConversation(conversationId: number): ConversationFile[] {
    return this.all<ConversationFile>(
      "SELECT * FROM conversation_files WHERE conversation_id = ? ORDER BY id",
      conversationId,
    );
  }

  /** How many files each of these Conversations has. */
  countByConversation(ids: readonly number[]): Map<number, number> {
    if (!ids.length) return new Map();
    return new Map(
      this.all<{ conversation_id: number; n: number }>(
        `SELECT conversation_id, COUNT(*) AS n FROM conversation_files
         WHERE conversation_id IN (SELECT value FROM json_each(?))
         GROUP BY conversation_id`,
        JSON.stringify(ids),
      ).map((r) => [r.conversation_id, r.n]),
    );
  }

  /** Delete those of these files that no message has claimed; returns them, for their bytes. */
  deletePending(ids: readonly number[]): ConversationFile[] {
    return this.all<ConversationFile>(
      `DELETE FROM conversation_files
       WHERE id IN (SELECT value FROM json_each(?)) AND message_id IS NULL
       RETURNING *`,
      JSON.stringify(ids),
    );
  }

  /** Delete the pending files uploaded before `before`; returns them, for their bytes. */
  sweepPending(before: string): ConversationFile[] {
    const stale = this.all<ConversationFile>(
      "SELECT * FROM conversation_files WHERE message_id IS NULL AND created_at < ?",
      before,
    );
    for (const file of stale)
      this.run("DELETE FROM conversation_files WHERE id = ?", file.id);
    return stale;
  }

  /** Of these ids, the ones no row names any more (their Conversation was deleted). */
  unknown(ids: readonly number[]): number[] {
    if (!ids.length) return [];
    const known = new Set(
      this.all<{ id: number }>(
        "SELECT id FROM conversation_files WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(ids),
      ).map((r) => r.id),
    );
    return ids.filter((id) => !known.has(id));
  }

  /** Record a Work Item's copy of a Conversation's file (slice 3); a second copy changes nothing. */
  addToItem(itemId: number, file: ConversationFile): void {
    this.run(
      `INSERT OR IGNORE INTO work_item_files (item_id, file_id, name, kind, mime, bytes)
       VALUES (?, ?, ?, ?, ?, ?)`,
      itemId,
      file.id,
      file.name,
      file.kind,
      file.mime,
      file.bytes,
    );
  }

  /** A Work Item's files, in the order they came. */
  ofItem(itemId: number): WorkItemFile[] {
    return this.all<WorkItemFile>(
      "SELECT * FROM work_item_files WHERE item_id = ? ORDER BY file_id",
      itemId,
    );
  }

  itemFile(itemId: number, fileId: number): WorkItemFile | undefined {
    return this.get<WorkItemFile>(
      "SELECT * FROM work_item_files WHERE item_id = ? AND file_id = ?",
      itemId,
      fileId,
    );
  }
}
