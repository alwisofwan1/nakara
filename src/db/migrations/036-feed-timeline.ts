// The channel feed pages by when posts began (#234): Work Items and
// Conversations are read newest start first, a page at a time, per factory.
import type { Migration } from "../migrate.ts";

export const feedTimeline: Migration = {
  version: 36,
  name: "feed-timeline",
  up(db) {
    db.exec(`
CREATE INDEX work_items_started ON work_items(factory_id, created_at, id);
CREATE INDEX conversations_started ON conversations(factory_id, created_at, id);`);
  },
  down(db) {
    db.exec(`
DROP INDEX work_items_started;
DROP INDEX conversations_started;`);
  },
};
