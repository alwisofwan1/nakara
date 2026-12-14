// A Linked Work Item (#148) waits for another Work Item, possibly in another
// factory, and starts no Run until that one's Pull Request merges. Plain
// INTEGER (no REFERENCES), so a rollback can drop the column.
import type { Migration } from "../migrate.ts";

export const linkedWorkItems: Migration = {
  version: 29,
  name: "linked-work-items",
  up(db) {
    db.exec(`
ALTER TABLE work_items ADD COLUMN waits_for INTEGER;
CREATE INDEX work_items_waits_for ON work_items(waits_for)
  WHERE waits_for IS NOT NULL;`);
  },
  // A rollback only loses which Work Item each one waited for.
  down(db) {
    db.exec(`
DROP INDEX work_items_waits_for;
ALTER TABLE work_items DROP COLUMN waits_for;`);
  },
};
