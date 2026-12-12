// A Work Item made from a Conversation (#145) remembers it: the Work Item
// page links back, and the Conversation lists the Work Items made from it.
// Plain INTEGER (no REFERENCES), so a rollback can drop the column.
import type { Migration } from "../migrate.ts";

export const conversationWorkItems: Migration = {
  version: 28,
  name: "conversation-work-items",
  up(db) {
    db.exec(`
ALTER TABLE work_items ADD COLUMN conversation_id INTEGER;
CREATE INDEX work_items_conversation ON work_items(conversation_id)
  WHERE conversation_id IS NOT NULL;`);
  },
  // A rollback only loses which Conversation a Work Item came from.
  down(db) {
    db.exec(`
DROP INDEX work_items_conversation;
ALTER TABLE work_items DROP COLUMN conversation_id;`);
  },
};
