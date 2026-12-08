// A factory's Daily Budget: the USD cap on what its Runs cost per UTC day
// (NULL falls back to NAKARA_DAILY_BUDGET_USD, 0 is no cap), and an index on
// runs(ended_at), since today's spend sums the runs that ended since 00:00 UTC.
import type { Migration } from "../migrate.ts";

export const dailyBudget: Migration = {
  version: 25,
  name: "daily-budget",
  up(db) {
    db.exec(`
ALTER TABLE factory_settings ADD COLUMN daily_budget_usd REAL;
CREATE INDEX runs_ended ON runs(ended_at);`);
  },
  // A rollback only loses the saved caps.
  down(db) {
    db.exec(`
DROP INDEX runs_ended;
ALTER TABLE factory_settings DROP COLUMN daily_budget_usd;`);
  },
};
