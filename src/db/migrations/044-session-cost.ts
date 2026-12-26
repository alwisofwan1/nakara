// What Claude reported for the whole session when a run ended. A resumed
// session's total holds every run before it, and Nakara recorded that total as
// the run's own cost, so a Work Item's cost, its Budget and the Daily Budget
// counted the earlier runs again each time. `cost_usd` becomes the run's own.
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../migrate.ts";

interface Row {
  id: number;
  item_id: number | null;
  session_id: string;
  cost_usd: number;
  status: string;
  error: string | null;
}

/** A run cut short has no total: its cost is estimated from its own stream. */
const estimated = (row: Row) =>
  row.status === "cancelled" ||
  row.status === "interrupted" ||
  (row.error ?? "").includes("is estimated from the streamed token usage");

/** Take what differs between a run's old and new cost off its item and its answer. */
function correct(db: DatabaseSync, row: Row, cost: number): void {
  db.prepare("UPDATE runs SET cost_usd = ? WHERE id = ?").run(cost, row.id);
  if (row.item_id !== null)
    db.prepare(
      "UPDATE work_items SET cost_usd = MAX(0, cost_usd + ?) WHERE id = ?",
    ).run(cost - row.cost_usd, row.item_id);
  db.prepare(
    `UPDATE conversation_messages SET meta = json_set(meta, '$.costUsd', ?)
     WHERE run_id = ? AND json_extract(meta, '$.costUsd') IS NOT NULL`,
  ).run(cost, row.id);
}

export const sessionCost: Migration = {
  version: 44,
  name: "session-cost",
  up(db) {
    db.exec("ALTER TABLE runs ADD COLUMN session_cost_usd REAL");
    const rows = db
      .prepare(
        `SELECT id, item_id, session_id, cost_usd, status, error FROM runs
         WHERE harness = 'claude' AND session_id IS NOT NULL AND cost_usd > 0
         ORDER BY id`,
      )
      .all() as unknown as Row[];
    const totals = new Map<string, number>();
    for (const row of rows) {
      if (estimated(row)) continue;
      const before = totals.get(row.session_id) ?? 0;
      totals.set(row.session_id, row.cost_usd);
      db.prepare("UPDATE runs SET session_cost_usd = ? WHERE id = ?").run(
        row.cost_usd,
        row.id,
      );
      // A lower total started again at zero: it is the run's own already.
      if (before > 0 && row.cost_usd >= before)
        correct(db, row, row.cost_usd - before);
    }
  },
  // The Nakara before this one records a session's total as each run's cost.
  down(db) {
    const rows = db
      .prepare(
        `SELECT id, item_id, session_id, cost_usd, status, error, session_cost_usd AS total
         FROM runs WHERE session_cost_usd IS NOT NULL`,
      )
      .all() as unknown as (Row & { total: number })[];
    for (const row of rows) correct(db, row, row.total);
    db.exec("ALTER TABLE runs DROP COLUMN session_cost_usd");
  },
};
