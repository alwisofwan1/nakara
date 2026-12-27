// A Work Item may wait for several others (#46): one row per link replaces
// the single `waits_for` of migration 029, and `link_group` names the offer a
// Work Item was made in (the id of the offer's first Work Item).
import type { DatabaseSync } from "node:sqlite";

import type { Migration } from "../migrate.ts";

/** When the item was told `kind` about `other`; malformed payloads never match. */
const told = (kind: string) => `(
  SELECT MIN(e.created_at) FROM events e
  WHERE e.item_id = w.id AND e.kind = '${kind}'
    AND CASE WHEN json_valid(e.payload)
             THEN json_type(e.payload, '$.waitsFor') = 'integer'
              AND json_extract(e.payload, '$.waitsFor') = w.waits_for
             ELSE 0 END)`;

export const workItemLinks: Migration = {
  version: 45,
  name: "work-item-links",
  up(db) {
    db.exec(`
CREATE TABLE work_item_links (
  item_id INTEGER NOT NULL REFERENCES work_items(id),
  waits_for_id INTEGER NOT NULL,
  closed_told_at TEXT,
  released_at TEXT,
  PRIMARY KEY (item_id, waits_for_id),
  CHECK (item_id <> waits_for_id)
) WITHOUT ROWID;
CREATE INDEX work_item_links_waits_for ON work_item_links(waits_for_id);
ALTER TABLE work_items ADD COLUMN link_group INTEGER;
-- An item that waits for itself is one \`down\` could not express: 0 names a
-- Work Item lost in the rollback. It counts as closed and is always asked
-- about, also when an earlier rollback's 0 was.
INSERT INTO work_item_links (item_id, waits_for_id, closed_told_at, released_at)
  SELECT w.id, CASE WHEN w.waits_for = w.id THEN 0 ELSE w.waits_for END,
         CASE WHEN w.waits_for <> w.id THEN ${told("dependency_closed")} END,
         CASE WHEN w.waits_for <> w.id THEN ${told("dependency_merged")} END
  FROM work_items w WHERE w.waits_for IS NOT NULL;
DROP INDEX work_items_waits_for;
ALTER TABLE work_items DROP COLUMN waits_for;`);
  },
  // The older release holds one link, and starts an item whose link points at
  // nothing: an item it could start by mistake waits for itself instead, which
  // that release never starts.
  down(db) {
    const waits = waitsBefore(db);
    db.exec(`
DROP TABLE work_item_links;
ALTER TABLE work_items DROP COLUMN link_group;
ALTER TABLE work_items ADD COLUMN waits_for INTEGER;
CREATE INDEX work_items_waits_for ON work_items(waits_for)
  WHERE waits_for IS NOT NULL;`);
    // The columns of migrations 034 and 041 came after it: keep that order.
    for (const [column, type] of [
      ["attempts", "INTEGER NOT NULL DEFAULT 1"],
      ["repository_plan", "TEXT"],
    ])
      db.exec(`
ALTER TABLE work_items RENAME COLUMN ${column} TO moved;
ALTER TABLE work_items ADD COLUMN ${column} ${type};
UPDATE work_items SET ${column} = moved;
ALTER TABLE work_items DROP COLUMN moved;`);
    const set = db.prepare("UPDATE work_items SET waits_for = ? WHERE id = ?");
    for (const [id, waitsFor] of waits) set.run(waitsFor, id);
  },
};

/** The one link the older release holds, for each item that has links. */
function waitsBefore(db: DatabaseSync): Map<number, number | null> {
  const rows = db
    .prepare(
      `SELECT l.item_id AS id, l.waits_for_id AS other,
              l.released_at IS NOT NULL AS released,
              o.id IS NOT NULL AS found, COALESCE(o.pr_merged, 0) AS merged,
              EXISTS (SELECT 1 FROM events e
                WHERE e.item_id = l.item_id AND e.kind = 'dependency_merged'
                  AND CASE WHEN json_valid(e.payload)
                           THEN json_type(e.payload, '$.waitsFor') = 'integer'
                            AND json_extract(e.payload, '$.waitsFor') = l.waits_for_id
                           ELSE 0 END) AS told
       FROM work_item_links l LEFT JOIN work_items o ON o.id = l.waits_for_id
       ORDER BY l.item_id, l.closed_told_at IS NOT NULL, l.waits_for_id`,
    )
    .all() as {
    id: number;
    other: number;
    released: number;
    found: number;
    merged: number;
    told: number;
  }[];
  const waits = new Map<number, number | null>();
  for (const [id, links] of Map.groupBy(rows, (r) => r.id)) {
    const [first] = links;
    if (!first) continue;
    const open = links.filter((l) => !l.merged);
    const [only] = open;
    if (first.released)
      waits.set(id, links.length === 1 && first.told ? first.other : null);
    // All merged: the older release reads that and starts it.
    else if (!only) waits.set(id, first.other);
    else waits.set(id, open.length === 1 && only.found ? only.other : id);
  }
  return waits;
}
