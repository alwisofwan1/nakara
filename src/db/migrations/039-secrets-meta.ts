// When each secret was set from the UI (#243): the secrets file holds the
// values; this table only the names and when, never a value.
import type { Migration } from "../migrate.ts";

export const secretsMeta: Migration = {
  version: 39,
  name: "secrets-meta",
  up(db) {
    db.exec(`
CREATE TABLE secrets_meta (
  name TEXT PRIMARY KEY,
  set_at TEXT NOT NULL
);`);
  },
  down(db) {
    db.exec("DROP TABLE secrets_meta");
  },
};
