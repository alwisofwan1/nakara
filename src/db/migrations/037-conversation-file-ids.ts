// A deleted Conversation's file ids are never handed out again (#237): an id
// names bytes on disk (`<id>-<name>`), a Work Item's copy
// (work_item_files.file_id) and an address browsers cache for a year. The
// table is rebuilt with AUTOINCREMENT, as 023 and 024 did for the others, and
// starts after the highest id the database still shows. The index serves the
// foreign key check of each deleted run, which would scan every message.
import type { Migration } from "../migrate.ts";
import {
  AUTO,
  highestIn,
  PLAIN,
  rebuild,
  seedSequence,
  swap,
} from "./id-sequence.ts";

export const conversationFileIds: Migration = {
  version: 37,
  name: "conversation-file-ids",
  up(db) {
    const used = Math.max(
      highestIn(db, "conversation_files", "id"),
      highestIn(db, "work_item_files", "file_id"),
    );
    rebuild(db, "conversation_files", swap(PLAIN, AUTO));
    seedSequence(db, "conversation_files", used);
    db.exec(
      "CREATE INDEX conversation_messages_run ON conversation_messages(run_id)",
    );
  },
  down(db) {
    db.exec("DROP INDEX conversation_messages_run");
    rebuild(db, "conversation_files", swap(AUTO, PLAIN));
  },
};
