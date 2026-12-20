// GitHub webhook deliveries (#187): each one recorded once by its
// X-GitHub-Delivery id, so a redelivery does nothing twice. Rows go after
// a week; a rollback forgets them.
import type { Migration } from "../migrate.ts";

export const githubDeliveries: Migration = {
  version: 33,
  name: "github-deliveries",
  up(db) {
    db.exec(`
CREATE TABLE github_deliveries (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  received_at TEXT NOT NULL
);`);
  },
  down(db) {
    db.exec("DROP TABLE github_deliveries;");
  },
};
