// Whether the Operator may confirm a factory's merges with admin rights
// (ADR-0006 rule 6): 1 is yes; NULL follows the repository's own rules.
import type { Migration } from "../migrate.ts";

export const adminMerge: Migration = {
  version: 42,
  name: "admin-merge",
  up(db) {
    db.exec("ALTER TABLE factory_settings ADD COLUMN admin_merge INTEGER");
  },
  // A rollback follows the repository's rules everywhere.
  down(db) {
    db.exec("ALTER TABLE factory_settings DROP COLUMN admin_merge");
  },
};
