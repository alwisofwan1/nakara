// Rules checks (ADR 0008 rule 1): each read-only look at a factory's
// repositories with what it cost, and the rules it proposed. They are apart
// from runs, which always belong to a Work Item or a Conversation. The two
// settings say what one check may cost and which model it uses.
import type { Migration } from "../migrate.ts";

export const rulesChecks: Migration = {
  version: 43,
  name: "rules-checks",
  up(db) {
    db.exec(`
CREATE TABLE rules_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  factory_id INTEGER NOT NULL REFERENCES factories(id),
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  harness TEXT NOT NULL,
  model TEXT,
  needs TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX rules_checks_factory ON rules_checks(factory_id, ended_at);
CREATE TABLE rules_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The check that proposed it, or the Work Item whose Foreman did.
  check_id INTEGER REFERENCES rules_checks(id),
  item_id INTEGER,
  factory_id INTEGER NOT NULL REFERENCES factories(id),
  repo TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  evidence TEXT NOT NULL,
  strength TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'applied', 'approved', 'refused', 'undone', 'replaced')),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  CHECK ((check_id IS NULL) <> (item_id IS NULL))
);
CREATE INDEX rules_proposals_factory ON rules_proposals(factory_id, status);
ALTER TABLE factory_settings ADD COLUMN rules_check_usd REAL;
ALTER TABLE factory_settings ADD COLUMN rules_check_model TEXT;`);
  },
  // A rollback loses the proposals; the rules already in factory.yaml stay.
  down(db) {
    db.exec(`
DROP TABLE rules_proposals;
DROP TABLE rules_checks;
ALTER TABLE factory_settings DROP COLUMN rules_check_usd;
ALTER TABLE factory_settings DROP COLUMN rules_check_model;`);
  },
};
