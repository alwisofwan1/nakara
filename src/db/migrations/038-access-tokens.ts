// Access Tokens (#242): named, scoped, revocable proofs that a client on
// /mcp is the Operator. Only a SHA-256 of each value is kept; the value is
// shown once when it is made.
import type { Migration } from "../migrate.ts";

export const accessTokens: Migration = {
  version: 38,
  name: "access-tokens",
  up(db) {
    db.exec(`
CREATE TABLE access_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'act')),
  factories TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  last_client TEXT,
  revoked_at TEXT
);`);
  },
  down(db) {
    db.exec("DROP TABLE access_tokens");
  },
};
