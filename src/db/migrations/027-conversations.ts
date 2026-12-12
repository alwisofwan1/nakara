// Conversations (ADR 0007): a read-only talk between the Operator and one or
// more Foremen that is not a Work Item. They get their own tables, and the
// runs table makes room for their Conversation Turns:
//
// - `item_id` may be NULL beside a new `conversation_id`; a CHECK keeps
//   exactly one of them set, so no read model can mistake one kind for the other.
// - `factory_id` names the Factory a Run is billed to. A Work Item's Runs copy
//   their item's (items never move between factories); a Conversation Turn in
//   Home has no item to read it from. The Daily Budget then reads one table
//   on one index instead of joining work_items.
//
// SQLite cannot relax NOT NULL or add a CHECK in place, so runs is rebuilt.
// Every row and id stays, its indexes come back, and sqlite_sequence keeps
// the highest id handed out (migration 024), not just the highest id left.
import type { DatabaseSync } from "node:sqlite";

import type { Migration } from "../migrate.ts";
import { seedSequence } from "./id-sequence.ts";

/** The columns every shape of runs shares, in order, after the owner columns. */
const RUN_COLUMNS = `role TEXT NOT NULL,
  agent TEXT NOT NULL,
  agent_type TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  session_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
  input TEXT NOT NULL,
  result TEXT,
  error TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  num_turns INTEGER,
  duration_ms INTEGER,
  log_path TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  instance_id TEXT,
  snapshots TEXT,
  review_verdict TEXT,
  tools TEXT,
  counts_review INTEGER NOT NULL DEFAULT 0`;

const SHARED = `role, agent, agent_type, harness, model, session_id, status, input, result, error,
  cost_usd, num_turns, duration_ms, log_path, started_at, ended_at, instance_id, snapshots,
  review_verdict, tools, counts_review`;

/**
 * The text migrations 001 to 026 left for runs, which every database at
 * version 26 shares: down restores it exactly, so the schema reads the same
 * as before the upgrade.
 */
const RUNS_026 = `CREATE TABLE "runs" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL REFERENCES work_items(id),
        role TEXT NOT NULL,
        agent TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        harness TEXT NOT NULL,
        model TEXT,
        session_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
        input TEXT NOT NULL,
        result TEXT,
        error TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        num_turns INTEGER,
        duration_ms INTEGER,
        log_path TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT
      , instance_id TEXT, snapshots TEXT, review_verdict TEXT, tools TEXT, counts_review INTEGER NOT NULL DEFAULT 0)`;

/** The indexes this migration adds to runs; down drops them with the columns they read. */
const NEW_INDEXES = ["runs_conversation", "runs_factory_ended"];

/** The highest id runs has handed out, so the rebuilt table never hands it out again. */
function runSequence(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'runs'")
    .get() as { seq: number } | undefined;
  return row?.seq ?? 0;
}

/**
 * Recreate runs in `create`'s shape, copying `columns` from `select` over
 * `runs_before_027`. The rows go aside with CREATE TABLE AS, not a rename:
 * renaming runs would rewrite the REFERENCES of evidence, learnings, scores
 * and conversation_messages to the old table. Every old row that matches
 * `kept` must come back; a mismatch fails the migration, which rolls back.
 */
function rebuildRuns(
  db: DatabaseSync,
  create: string,
  columns: string,
  select: string,
  kept: string,
): void {
  const seq = runSequence(db);
  // Its indexes and triggers go with the table; make them again after the rows.
  const objects = (
    db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE tbl_name = 'runs' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type = 'trigger', name",
      )
      .all() as { name: string; sql: string }[]
  ).filter((o) => !NEW_INDEXES.includes(o.name));
  db.exec("CREATE TABLE runs_before_027 AS SELECT * FROM runs");
  db.exec("DROP TABLE runs");
  db.exec(create);
  db.exec(`INSERT INTO runs (${columns}) ${select}`);
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const expected = count(
    `SELECT COUNT(*) AS n FROM runs_before_027 WHERE ${kept}`,
  );
  const copied = count("SELECT COUNT(*) AS n FROM runs");
  if (copied !== expected)
    throw new Error(
      `Rebuilding runs copied ${copied} of ${expected} rows; a run whose work item is gone cannot be kept.`,
    );
  db.exec("DROP TABLE runs_before_027");
  for (const o of objects) db.exec(o.sql);
  seedSequence(db, "runs", seq);
}

export const conversations: Migration = {
  version: 27,
  name: "conversations",
  up(db) {
    db.exec(`
CREATE TABLE conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- NULL: Home, which belongs to no Factory.
  factory_id INTEGER REFERENCES factories(id),
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Its newest message: the feed's order, which a timestamp cannot keep
  -- for two messages in the same millisecond.
  last_message_id INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX conversations_feed ON conversations(factory_id, last_message_id);

CREATE TABLE conversation_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  author TEXT NOT NULL CHECK (author IN ('operator', 'foreman', 'nakara')),
  -- The Factory whose Foreman wrote it; only a Foreman's message has one.
  factory_id INTEGER REFERENCES factories(id),
  -- The Conversation Turn that wrote it.
  run_id INTEGER REFERENCES runs(id),
  body TEXT NOT NULL,
  -- JSON: what the message carries beside its text (tools used, offers).
  meta TEXT,
  created_at TEXT NOT NULL,
  CHECK ((author = 'foreman') = (factory_id IS NOT NULL))
);
CREATE INDEX conversation_messages_thread ON conversation_messages(conversation_id, id);`);

    rebuildRuns(
      db,
      `CREATE TABLE runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER REFERENCES work_items(id),
  conversation_id INTEGER REFERENCES conversations(id),
  factory_id INTEGER NOT NULL REFERENCES factories(id),
  ${RUN_COLUMNS},
  CHECK ((item_id IS NULL) <> (conversation_id IS NULL))
)`,
      `id, item_id, factory_id, ${SHARED}`,
      `SELECT r.id, r.item_id, w.factory_id, ${SHARED.replaceAll(/(\w+)/g, "r.$1")}
       FROM runs_before_027 r JOIN work_items w ON w.id = r.item_id`,
      "1",
    );
    db.exec(`
-- Only Conversation Turns: nearly every run is a Work Item's, and a full
-- index of NULLs would also tell the planner it is not worth reading.
CREATE INDEX runs_conversation ON runs(conversation_id, factory_id, id) WHERE conversation_id IS NOT NULL;
CREATE INDEX runs_factory_ended ON runs(factory_id, ended_at);`);
  },
  // Loses only what this migration added: the Conversations, their messages
  // and their turns. Work Item runs keep every row and id.
  down(db) {
    rebuildRuns(
      db,
      RUNS_026,
      `id, item_id, ${SHARED}`,
      `SELECT id, item_id, ${SHARED} FROM runs_before_027 WHERE item_id IS NOT NULL`,
      "item_id IS NOT NULL",
    );
    db.exec(`
DROP TABLE conversation_messages;
DROP TABLE conversations;`);
  },
};
