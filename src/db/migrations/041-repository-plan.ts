// The Repository Rules a Work Item works by (ADR 0008), copied when its first
// Foreman Turn starts, and the repository and branch settled for its code.
// NULL for items from before: they keep GitHub's default branch and Nakara's
// own branch name.
import type { Migration } from "../migrate.ts";

export const repositoryPlan: Migration = {
  version: 41,
  name: "repository-plan",
  up(db) {
    db.exec("ALTER TABLE work_items ADD COLUMN repository_plan TEXT");
  },
  // A rollback loses the copied rules: older Nakara knows none.
  down(db) {
    db.exec("ALTER TABLE work_items DROP COLUMN repository_plan");
  },
};
