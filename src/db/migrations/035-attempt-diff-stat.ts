// Best-of-N attempts (#23, slice 3): the size of each attempt's change, as
// `git diff --shortstat` put it when the attempt reported, for the Item
// page's Attempts card. A rollback forgets it.
import type { Migration } from "../migrate.ts";

export const attemptDiffStat: Migration = {
  version: 35,
  name: "attempt-diff-stat",
  up(db) {
    db.exec("ALTER TABLE item_attempts ADD COLUMN diff_stat TEXT;");
  },
  down(db) {
    db.exec("ALTER TABLE item_attempts DROP COLUMN diff_stat;");
  },
};
