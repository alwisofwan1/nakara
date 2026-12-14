// A Work Item's thread message may carry what it is about (#150): the
// "Routed to reviewer" card names the agent, the action, and the item's runs
// and spend then. Nullable TEXT (JSON), so a rollback can drop the column.
import type { Migration } from "../migrate.ts";

export const messageMeta: Migration = {
  version: 30,
  name: "message-meta",
  up(db) {
    db.exec("ALTER TABLE messages ADD COLUMN meta TEXT;");
  },
  // A rollback only loses the cards' details; their text stays.
  down(db) {
    db.exec("ALTER TABLE messages DROP COLUMN meta;");
  },
};
