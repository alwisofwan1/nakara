// Each tool call through a Connector (#243, slice 2), from Conversation
// turns and agent runs, for the Connector's usage. Rows older than 30 days
// are pruned.
import type { Migration } from "../migrate.ts";

export const connectorCalls: Migration = {
  version: 40,
  name: "connector-calls",
  up(db) {
    db.exec(`
CREATE TABLE connector_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  factory_id INTEGER NOT NULL,
  connector TEXT NOT NULL,
  tool TEXT NOT NULL,
  run_id INTEGER,
  conversation_id INTEGER,
  ok INTEGER NOT NULL DEFAULT 1,
  at TEXT NOT NULL
);
CREATE INDEX connector_calls_by_connector ON connector_calls (factory_id, connector, at);
CREATE INDEX connector_calls_by_at ON connector_calls (at);`);
  },
  down(db) {
    db.exec("DROP TABLE connector_calls");
  },
};
