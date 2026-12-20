// Best-of-N implement (#23): a Work Item's first implement can run as N
// attempts, each in its own clone on its own branch. The item copies N from
// its factory (ADR 0006); each attempt's run carries its number, and
// item_attempts keeps what Nakara learned of each attempt. A rollback forgets
// the attempts; their runs stay as plain runs.
import type { Migration } from "../migrate.ts";

export const attempts: Migration = {
  version: 34,
  name: "attempts",
  up(db) {
    db.exec(`
ALTER TABLE work_items ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;
ALTER TABLE factory_settings ADD COLUMN attempts INTEGER;
ALTER TABLE runs ADD COLUMN attempt INTEGER;
CREATE TABLE item_attempts (
  item_id INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  branch TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  repo TEXT,
  head TEXT,
  verify TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (item_id, attempt)
);`);
  },
  down(db) {
    db.exec(`
DROP TABLE item_attempts;
ALTER TABLE runs DROP COLUMN attempt;
ALTER TABLE factory_settings DROP COLUMN attempts;
ALTER TABLE work_items DROP COLUMN attempts;`);
  },
};
