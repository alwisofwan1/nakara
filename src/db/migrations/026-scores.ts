// What a scorer judged (#75): one row per sampled agent run and scorer,
// written when the SCORE run is queued and completed when it ends, so a
// sampled run is judged once and a failed judge is counted, not lost.
import type { Migration } from "../migrate.ts";

export const scores: Migration = {
  version: 26,
  name: "scores",
  up(db) {
    db.exec(`
CREATE TABLE scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES work_items(id),
  run_id INTEGER NOT NULL REFERENCES runs(id),
  score_run_id INTEGER NOT NULL UNIQUE REFERENCES runs(id),
  scorer TEXT NOT NULL,
  agent TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  label TEXT,
  score REAL,
  passed INTEGER,
  reason TEXT,
  created_at TEXT NOT NULL,
  scored_at TEXT
);
CREATE UNIQUE INDEX scores_once ON scores(run_id, scorer);
CREATE INDEX scores_item ON scores(item_id);`);
  },
  // Only the judgments are lost; the SCORE runs stay.
  down(db) {
    db.exec("DROP TABLE scores;");
  },
};
