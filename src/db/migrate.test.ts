import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { listSnapshots } from "../backup.ts";
import { type FactorySeed, Store, stubFactorySeed } from "../db.ts";
import {
  DEFAULT_MAX_REVIEWS,
  DEFAULT_MAX_REVISIONS,
  DEFAULT_MAX_RUNS,
} from "../domain/policy.ts";
import { MIGRATIONS, migrate, migrateDown, schemaVersion } from "./migrate.ts";

function tempDir(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-migrate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// sqlite_sequence is left out: SQLite never drops it, so a downgrade past
// migration 023 keeps it, empty, where the older schema had none.
const schema = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name <> 'sqlite_sequence' ORDER BY type, name",
    )
    .all();

const freshSchema = () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const result = schema(store.db);
  store.close();
  return result;
};

/** The schema of a new database migrated up to `version`, for tests of an older migration that later ones would change. */
const schemaAt = (version: number) => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, version),
  });
  const result = schema(db);
  db.close();
  return result;
};

/** The schema versioned migrations started from. */
const baselineSchema = () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 1) });
  const result = schema(db);
  db.close();
  return result;
};

const FIXTURE = new URL("fixtures/nakara-d059536.db", import.meta.url).pathname;

test("a database from main@d059536 migrates to the schema of a fresh one", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  copyFileSync(FIXTURE, path);
  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 99,
  });
  assert.equal(store.schemaVersion, MIGRATIONS.length);
  assert.equal(schemaVersion(store.db), MIGRATIONS.length);
  assert.deepEqual(schema(store.db), freshSchema());
  const item = store.item(1);
  assert.equal(item?.title, "Fixture item");
  assert.equal(item?.budget_usd, 7);
  assert.deepEqual(JSON.parse(store.approvals(1)[0]?.options ?? "null"), [
    "a",
    "b",
  ]);
  assert.equal(store.runs(1).length, 1);
  assert.equal(store.getKv("cursor"), "1");
  store.close();
});

test("a database with ad hoc columns is rebuilt to the baseline without an env budget in its DDL", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const legacy = new DatabaseSync(path);
  // Tables as created before budgets and question options existed.
  legacy.exec(`CREATE TABLE work_items (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, request TEXT NOT NULL, requester TEXT,
    source TEXT NOT NULL, source_ref TEXT UNIQUE, source_url TEXT, repo TEXT, automation TEXT,
    stage TEXT NOT NULL DEFAULT 'intake', status TEXT NOT NULL DEFAULT 'active',
    spec_state TEXT NOT NULL DEFAULT 'none', review_count INTEGER NOT NULL DEFAULT 0,
    revision_count INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
    issue_url TEXT, pr_url TEXT, pr_merged INTEGER NOT NULL DEFAULT 0, foreman_session TEXT,
    foreman_turns INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE approvals (id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES work_items(id),
    kind TEXT NOT NULL, prompt TEXT NOT NULL, ref_url TEXT, status TEXT NOT NULL DEFAULT 'pending',
    answer TEXT, created_at TEXT NOT NULL, resolved_at TEXT);
    INSERT INTO work_items (title, request, source, source_ref, cost_usd, created_at, updated_at)
    VALUES ('Old', 'Request', 'manual', 'gh:1', 3, '2026-01-01', '2026-01-01');
    INSERT INTO approvals (item_id, kind, prompt, created_at) VALUES (1, 'spec', 'Ok?', '2026-01-01');`);
  legacy.close();

  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 22,
  });
  assert.deepEqual(schema(store.db), freshSchema());
  assert.equal(store.item(1)?.budget_usd, 22);
  assert.equal(store.itemBySourceRef("gh:1")?.cost_usd, 3);
  assert.equal(store.approvals(1)[0]?.options, null);
  assert.equal(
    store.db.prepare("PRAGMA foreign_key_list(approvals)").all().length,
    1,
  );
  assert.equal(
    (
      store.db.prepare("PRAGMA foreign_key_list(approvals)").get() as {
        table: string;
      }
    ).table,
    "work_items",
  );
  store.close();
});

test("a database at the baseline gets the hot-path indexes with its data intact", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const backup = { dir: join(dir, "backups"), keep: 5 };
  copyFileSync(FIXTURE, path);
  const db = new DatabaseSync(path);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 1) });
  assert.equal(schemaVersion(db), 1);
  const before = contents(db);
  db.close();

  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
    backup,
  });
  assert.equal(schemaVersion(store.db), MIGRATIONS.length);
  assert.deepEqual(schema(store.db), freshSchema());
  assert.deepEqual(contents(store.db), before);
  assert.deepEqual(
    listSnapshots(backup.dir).map((s) => s.reason),
    ["pre-migration-002"],
  );
  const plan = store.db
    .prepare("EXPLAIN QUERY PLAN SELECT id FROM runs WHERE status = 'queued'")
    .all()
    .map((r) => r.detail);
  assert.deepEqual(plan, [
    "SEARCH runs USING COVERING INDEX runs_status (status=?)",
  ]);
  store.close();
});

test("migration 003 keeps every run and lets only known statuses in, interrupted included", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  copyFileSync(FIXTURE, path);
  const db = new DatabaseSync(path);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 2) });
  for (const status of ["queued", "running", "failed", "cancelled"])
    db.prepare(
      "INSERT INTO runs (item_id, role, agent, agent_type, harness, session_id, status, input, started_at) VALUES (1, 'agent', 'implement', 'IMPLEMENT', 'claude', 's-1', ?, 'go', 't')",
    ).run(status);
  const before = contents(db);
  db.close();

  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
  });
  assert.equal(schemaVersion(store.db), MIGRATIONS.length);
  assert.deepEqual(schema(store.db), freshSchema());
  assert.deepEqual(contents(store.db), before);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
  const [run] = store.runs(1);
  assert.ok(run);
  store.db
    .prepare("UPDATE runs SET status = 'interrupted' WHERE id = ?")
    .run(run.id);
  assert.equal(store.runById(run.id)?.status, "interrupted");
  assert.throws(
    () =>
      store.db
        .prepare("UPDATE runs SET status = 'paused' WHERE id = ?")
        .run(run.id),
    /CHECK constraint failed/,
  );
  store.close();
});

test("migration 003 rolls back on a run status this Nakara does not know", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  copyFileSync(FIXTURE, path);
  const db = new DatabaseSync(path);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 2) });
  db.exec("UPDATE runs SET status = 'weird'");
  const before = { schema: schema(db), data: contents(db) };
  assert.throws(
    () => migrate(db, { defaultBudgetUsd: 15 }),
    /Schema migration 3 \(interrupted-runs\) failed and was rolled back: CHECK constraint failed/,
  );
  assert.equal(schemaVersion(db), 2);
  assert.deepEqual(schema(db), before.schema);
  assert.deepEqual(contents(db), before.data);
  db.close();
});

test("a failing migration rolls back and leaves user_version unchanged", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  new Store(path, { factory: stubFactorySeed, defaultBudgetUsd: 15 }).close();
  const db = new DatabaseSync(path);
  const before = schema(db);
  assert.throws(
    () =>
      migrate(db, {
        defaultBudgetUsd: 15,
        migrations: [
          ...MIGRATIONS,
          {
            version: MIGRATIONS.length + 1,
            name: "broken",
            up(db) {
              db.exec("CREATE TABLE half_done (id INTEGER PRIMARY KEY)");
              db.exec("ALTER TABLE work_items ADD COLUMN extra TEXT");
              db.exec("SELECT * FROM no_such_table");
            },
          },
        ],
      }),
    new RegExp(
      `Schema migration ${MIGRATIONS.length + 1} \\(broken\\) failed and was rolled back: no such table`,
    ),
  );
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(schema(db), before);
  db.close();
});

test("an existing database is snapshotted before a pending migration runs", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const backup = { dir: join(dir, "backups"), keep: 5 };
  copyFileSync(FIXTURE, path);

  new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
    backup,
  }).close();
  const [taken, ...rest] = listSnapshots(backup.dir);
  assert.equal(rest.length, 0);
  assert.equal(taken?.reason, "pre-migration-001");
  // The snapshot holds the database as it was before migrating.
  const snap = new DatabaseSync(taken?.path ?? "", { readOnly: true });
  assert.equal(schemaVersion(snap), 0);
  snap.close();

  // Nothing pending, or nothing to lose: no snapshot.
  new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
    backup,
  }).close();
  new Store(join(dir, "fresh.db"), {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
    backup,
  }).close();
  assert.equal(listSnapshots(backup.dir).length, 1);
});

test("a database from a newer Nakara is refused", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const backup = { dir: join(dir, "backups"), keep: 5 };
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  db.close();
  assert.throws(
    () =>
      new Store(path, {
        factory: stubFactorySeed,
        defaultBudgetUsd: 15,
        backup,
      }),
    new RegExp(
      `schema version ${MIGRATIONS.length + 1}, but this Nakara knows versions up to ${MIGRATIONS.length}: the database is from a newer Nakara`,
    ),
  );
  assert.equal(listSnapshots(backup.dir).length, 0);
});

/** A pre-versioned database with every table, where budget_usd was appended by ALTER TABLE. */
function legacyDatabase(path: string) {
  const db = new DatabaseSync(path);
  const rows = baselineSchema() as { type: string; sql: string | null }[];
  // Tables before the indexes on them.
  for (const { sql } of rows.sort((a, b) => b.type.localeCompare(a.type)))
    if (sql) db.exec(sql.replace("  budget_usd REAL NOT NULL,\n", ""));
  db.exec(`ALTER TABLE work_items ADD COLUMN budget_usd REAL NOT NULL DEFAULT 15;
    INSERT INTO work_items (title, request, source, source_ref, cost_usd, created_at, updated_at)
    VALUES ('Old', 'Request', 'manual', 'gh:1', 3, 't0', 't0');
    INSERT INTO events (item_id, kind, payload, created_at) VALUES (1, 'work_received', '{}', 't1');
    INSERT INTO runs (item_id, role, agent, agent_type, harness, status, input, started_at)
    VALUES (1, 'foreman', 'foreman', 'foreman', 'claude', 'succeeded', 'go', 't2');
    INSERT INTO messages (item_id, author, body, created_at) VALUES (1, 'factory', 'Hi', 't3');
    INSERT INTO approvals (item_id, kind, prompt, options, created_at) VALUES (1, 'question', 'Which?', '["a"]', 't4');
    INSERT INTO kv (key, value) VALUES ('cursor', '7');`);
  return db;
}

const TABLES = [
  "work_items",
  "events",
  "runs",
  "messages",
  "approvals",
  "kv",
] as const;

// Without what a Store adds on open: the instance that holds the database
// (kv), the runs' instance_id column, empty for runs before migration 004,
// their snapshots column, empty for runs before migration 006, their
// review_verdict column, empty for runs before migration 007, and their tools
// column, empty for runs before migration 008.
const contents = (db: DatabaseSync) =>
  Object.fromEntries(
    TABLES.map((t) => [
      t,
      db
        .prepare(
          `SELECT * FROM ${t} ${t === "kv" ? "WHERE key != 'instance'" : ""} ORDER BY 1`,
        )
        .all()
        // Columns that later migrations add: compare the rows without them.
        .map(
          ({
            instance_id,
            factory_id,
            conversation_id,
            link_group,
            repository_plan,
            meta,
            snapshots,
            review_verdict,
            tools,
            max_runs,
            run_count,
            max_reviews,
            max_revisions,
            request_edited,
            counts_review,
            spec_rule,
            spec_requested,
            automation_instructions,
            automation_display_name,
            gate_checks,
            attempts,
            attempt,
            session_cost_usd,
            ...row
          }) => {
            assert.equal(instance_id ?? null, null);
            // Migration 034: older items run one implement, and no older run is an attempt.
            if (t === "work_items") assert.equal(attempts ?? 1, 1);
            assert.equal(attempt ?? null, null);
            assert.equal(session_cost_usd ?? null, null);
            // Migration 027: every run before it belongs to a Work Item.
            assert.equal(conversation_id ?? null, null);
            // Migration 045: no older item was made in a group.
            assert.equal(link_group ?? null, null);
            // Migration 041: older items keep no plan.
            assert.equal(repository_plan ?? null, null);
            // Migration 030: no older message carries meta.
            assert.equal(meta ?? null, null);
            assert.equal(tools ?? null, null);
            assert.equal(snapshots ?? null, null);
            assert.equal(review_verdict ?? null, null);
            // Migration 012 flags nothing that existed before it.
            assert.equal(request_edited ?? 0, 0);
            // Migration 016 marks no run that existed before it as a counted review.
            assert.equal(counts_review ?? 0, 0);
            // Migration 019: existing items keep today's Spec behaviour and asked for none.
            if (t === "work_items" && spec_rule !== undefined) {
              assert.equal(spec_rule, "when_asked");
              assert.equal(spec_requested, 0);
            }
            // Migration 020: items before it keep no copy of their Automation.
            assert.equal(automation_instructions ?? null, null);
            assert.equal(automation_display_name ?? null, null);
            // Migration 021: items before it add no Handoff Gate checks.
            if (t === "work_items" && gate_checks !== undefined)
              assert.equal(gate_checks, "[]");
            if (t === "work_items" && factory_id !== undefined)
              assert.equal(typeof factory_id, "number");
            // Migration 015 gives existing items the default review and revision limits.
            if (t === "work_items" && max_reviews !== undefined) {
              assert.equal(max_reviews, DEFAULT_MAX_REVIEWS);
              assert.equal(max_revisions, DEFAULT_MAX_REVISIONS);
            }
            if (t === "work_items" && max_runs !== undefined) {
              assert.equal(max_runs, DEFAULT_MAX_RUNS);
              // Migration 010 counts the runs the item already has.
              assert.equal(
                run_count,
                (
                  db
                    .prepare("SELECT COUNT(*) AS n FROM runs WHERE item_id = ?")
                    .get(row.id as number) as { n: number }
                ).n,
              );
            }
            return row;
          },
        ),
    ]),
  );

test("a drifted pre-versioned database is rebuilt with its data and foreign keys intact", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const legacy = legacyDatabase(path);
  const before = contents(legacy);
  legacy.close();

  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 22,
  });
  const db = store.db;
  assert.deepEqual(schema(db), freshSchema());
  const after = contents(db);
  for (const table of TABLES) assert.deepEqual(after[table], before[table]);
  // The item keeps the budget it had; the leaked DDL default is gone.
  assert.equal(store.item(1)?.budget_usd, 15);
  for (const child of ["events", "runs", "messages", "approvals"])
    assert.ok(
      db
        .prepare(`SELECT "table" FROM pragma_foreign_key_list('${child}')`)
        .all()
        .some((r) => r.table === "work_items"),
      child,
    );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'events_pending'",
      )
      .get(),
  );
  store.close();
});

test("unknown columns and indexes stop the baseline before it changes anything", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const legacy = legacyDatabase(path);
  legacy.exec(`ALTER TABLE runs ADD COLUMN notes TEXT;
    UPDATE runs SET notes = 'keep me';
    CREATE INDEX work_items_repo ON work_items(repo);`);
  const before = { schema: schema(legacy), data: contents(legacy) };
  legacy.close();

  assert.throws(
    () => new Store(path, { factory: stubFactorySeed, defaultBudgetUsd: 15 }),
    /does not know \(work_items: index work_items_repo; runs: column notes\)/,
  );
  const db = new DatabaseSync(path);
  assert.equal(schemaVersion(db), 0);
  assert.deepEqual(schema(db), before.schema);
  assert.deepEqual(contents(db), before.data);
  db.close();
});

test("a migration error is reported even when no transaction is left to roll back", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  assert.throws(
    () =>
      migrate(db, {
        defaultBudgetUsd: 15,
        migrations: [
          {
            version: 1,
            name: "ends-transaction",
            up(db) {
              db.exec("COMMIT");
              throw new Error("the real cause");
            },
          },
        ],
      }),
    /Schema migration 1 \(ends-transaction\) failed: the real cause/,
  );
  db.close();
});

const NAKARA_SEED: FactorySeed = {
  slug: "nakara",
  name: "Nakara",
  description: "Default SDLC factory",
  avatar_color: "#6d4aff",
  foreman_handle: "nakara",
  definition_dir: "/srv/nakara/factory",
  definition_mode: "repo",
};

/** The fixture at version 4 with two more items and an event whose item is gone. */
function atVersion4(path: string) {
  copyFileSync(FIXTURE, path);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 4) });
  db.exec(`
    INSERT INTO work_items (id, title, request, requester, source, source_ref, stage, spec_state,
      cost_usd, budget_usd, pr_url, foreman_session, created_at, updated_at)
    VALUES
      (7, 'Fix login', 'It fails', 'alice', 'github', 'gh:acme/web#7', 'reviewing', 'approved',
        4.25, 15, 'https://github.com/acme/web/pull/8', 'session-1', '2026-01-01', '2026-01-02'),
      (9, 'Weekly check', 'Check health', NULL, 'schedule', NULL, 'complete', 'none',
        1.5, 10, NULL, NULL, '2026-02-01', '2026-02-03');
    INSERT INTO events (item_id, kind, payload, created_at) VALUES (999, 'work_received', '{}', '2026-01-01');
  `);
  const rows = db
    .prepare("SELECT * FROM work_items ORDER BY id")
    .all()
    .map((row) => ({ ...row }));
  db.close();
  return rows;
}

test("migration 005 assigns every item to the first factory, once, and leaves orphans alone", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const backup = { dir: join(dir, "backups"), keep: 5 };
  const before = atVersion4(path);
  assert.equal(before.length, 3);

  let seeded = 0;
  const open = () =>
    new Store(path, {
      defaultBudgetUsd: 15,
      backup,
      factory: () => {
        seeded++;
        return NAKARA_SEED;
      },
    });
  for (const restart of [1, 2, 3]) {
    const store = open();
    assert.equal(
      schemaVersion(store.db),
      MIGRATIONS.length,
      `restart ${restart}`,
    );
    const factories = store.repos.factories.factories();
    assert.equal(factories.length, 1);
    const [factory] = factories;
    assert.deepEqual(
      { ...factory, id: undefined, created_at: undefined },
      {
        ...NAKARA_SEED,
        id: undefined,
        created_at: undefined,
        // Migration 018: no move recorded an archive.
        archive_dir: null,
      },
    );
    assert.deepEqual(
      store.db
        .prepare("SELECT * FROM work_items ORDER BY id")
        .all()
        // Migration 010, 012, 015, 019, 020 and 021's columns are checked by
        // contents(); 028's conversation_id and 045's link_group are null
        // for every older item.
        .map(
          ({
            conversation_id,
            link_group,
            repository_plan,
            max_runs,
            run_count,
            request_edited,
            max_reviews,
            max_revisions,
            spec_rule,
            spec_requested,
            automation_instructions,
            automation_display_name,
            gate_checks,
            attempts,
            ...row
          }) => {
            assert.equal(conversation_id, null);
            assert.equal(link_group, null);
            assert.equal(repository_plan, null);
            // Migration 034: one implement run, as before.
            assert.equal(attempts, 1);
            return row;
          },
        ),
      before.map((row) => ({ ...row, factory_id: factory?.id })),
    );
    // The orphan event is still there, and the only violation.
    assert.deepEqual(
      store.db
        .prepare("PRAGMA foreign_key_check")
        .all()
        .map((v) => [v.table, v.parent]),
      [["events", "work_items"]],
    );
    assert.equal(store.runs(1).length, 1);
    store.close();
  }
  assert.equal(seeded, 1);
  assert.deepEqual(
    listSnapshots(backup.dir).map((s) => s.reason),
    ["pre-migration-005"],
  );

  // Item ids stay global, and an unknown factory is refused. Migration 023
  // counts the orphan event's item 999 as used, so 999 is not handed out.
  const store = open();
  const item = store.createItem({
    title: "New",
    request: "R",
    source: "manual",
  });
  assert.equal(item.id, 1000);
  assert.equal(item.factory_id, store.repos.factories.defaultFactory().id);
  assert.throws(() =>
    store.db
      .prepare("UPDATE work_items SET factory_id = 99 WHERE id = 1000")
      .run(),
  );
  store.close();
});

test("migration 005 refuses to run without a seed, or when the seed fails, and changes nothing", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const before = atVersion4(path);
  assert.throws(
    () => new Store(path, { defaultBudgetUsd: 15 }),
    /migration 5 \(factory-registry\) failed and was rolled back: The first factory needs a seed/,
  );
  assert.throws(
    () =>
      new Store(path, {
        defaultBudgetUsd: 15,
        factory: () => {
          throw new Error("definition does not load");
        },
      }),
    /definition does not load/,
  );
  const db = new DatabaseSync(path);
  assert.equal(schemaVersion(db), 4);
  assert.deepEqual(
    db
      .prepare("SELECT * FROM work_items ORDER BY id")
      .all()
      .map((row) => ({ ...row })),
    before,
  );
  db.close();
  // A fresh database on disk needs the seed too.
  assert.throws(
    () => new Store(join(dir, "fresh.db"), { defaultBudgetUsd: 15 }),
    /needs a seed/,
  );
});

const VERSION_8 = MIGRATIONS.slice(0, 8);

test("a downgrade undoes the newer migrations so an older release accepts the database", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
  });
  store.createItem({ title: "Kept", request: "r", source: "manual" });
  store.close();
  const older = new DatabaseSync(":memory:");
  migrate(older, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: VERSION_8,
  });
  const olderSchema = schema(older);
  older.close();

  const db = new DatabaseSync(path);
  const backup = { dir: join(dir, "backups"), keep: 5 };
  assert.equal(migrateDown(db, 8, { backup }), 8);
  assert.equal(schemaVersion(db), 8);
  assert.deepEqual(schema(db), olderSchema);
  assert.equal(
    (db.prepare("SELECT title FROM work_items").get() as { title: string })
      .title,
    "Kept",
  );
  assert.deepEqual(
    listSnapshots(backup.dir).map((s) => s.reason),
    ["pre-downgrade-008"],
  );
  // The older release starts; a later upgrade migrates forward again.
  assert.equal(migrate(db, { defaultBudgetUsd: 15, migrations: VERSION_8 }), 8);
  assert.equal(migrate(db, { defaultBudgetUsd: 15 }), MIGRATIONS.length);
  db.close();
});

test("a downgrade past a migration without down refuses and changes nothing", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  new Store(path, { factory: stubFactorySeed, defaultBudgetUsd: 15 }).close();
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const before = schema(db);
  assert.throws(
    () => migrateDown(db, 7),
    /migration 8 \(run-tools\) cannot be undone: restore the pre-migration-008 snapshot/,
  );
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(schema(db), before);
  assert.equal(migrateDown(db, MIGRATIONS.length), MIGRATIONS.length);
});

test("migration 015 adds factory settings, gives existing items the default limits, and down restores version 14", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const VERSION_14 = MIGRATIONS.slice(0, 14);
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: VERSION_14,
  });
  const version14 = schema(db);
  db.exec(`INSERT INTO work_items (title, request, source, budget_usd, factory_id, created_at, updated_at)
           VALUES ('Old', 'r', 'manual', 9, 1, 'now', 'now')`);

  migrate(db, {
    defaultBudgetUsd: 15,
    defaultMaxReviews: 3,
    defaultMaxRevisions: 4,
  });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT budget_usd, max_runs, max_reviews, max_revisions FROM work_items",
        )
        .get(),
    },
    {
      budget_usd: 9,
      max_runs: DEFAULT_MAX_RUNS,
      max_reviews: 3,
      max_revisions: 4,
    },
  );
  db.exec(
    "INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (1, 5, 'now')",
  );
  // Every limit is nullable: NULL means the environment default.
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT budget_usd, max_reviews, max_revisions, max_runs FROM factory_settings",
        )
        .get(),
    },
    { budget_usd: 5, max_reviews: null, max_revisions: null, max_runs: null },
  );

  assert.equal(migrateDown(db, 14), 14);
  assert.deepEqual(schema(db), version14);
  assert.equal(
    (db.prepare("SELECT title FROM work_items").get() as { title: string })
      .title,
    "Old",
  );
});

test("migration 016 marks the in-flight dispatched reviews, and their continuations, so a stop after the upgrade gives the review back", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "nakara.db");
  const db = new DatabaseSync(path);
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 15),
  });
  for (let i = 0; i < 7; i++)
    db.exec(`INSERT INTO work_items (title, request, source, budget_usd, factory_id, review_count, created_at, updated_at)
             VALUES ('Item', 'r', 'manual', 15, 1, 1, 'now', 'now')`);
  const run = (
    item: number,
    status: string,
    session: string | null,
    input: string,
    agentType = "REVIEW",
  ) =>
    Number(
      db
        .prepare(
          "INSERT INTO runs (item_id, role, agent, agent_type, harness, session_id, status, input, started_at) VALUES (?, 'agent', ?, ?, 'codex', ?, ?, ?, 'now')",
        )
        .run(
          item,
          agentType === "REVIEW" ? "review" : "implement",
          agentType,
          session,
          status,
          input,
        ).lastInsertRowid,
    );
  const resume =
    "Nakara restarted while you were working, and your run was interrupted. Continue the task where you left off; the workspace still has the work you already did.";
  // A dispatch, queued: no session yet.
  const queued = run(1, "queued", null, "Review the PR.");
  // A follow-up of a finished review resumes its session: it never counted.
  run(2, "succeeded", "s-2", "Review the PR.");
  run(2, "running", "s-2", "Look again at a.ts.");
  // A dispatch, running: its session is new.
  const running = run(3, "running", "s-3", "Review the PR.");
  // The run that resumes an interrupted dispatch counts; one that resumes an interrupted follow-up does not.
  run(4, "interrupted", "s-4", "Review the PR.");
  const resumed = run(4, "queued", "s-4", resume);
  run(5, "succeeded", "s-5", "Review the PR.");
  run(5, "interrupted", "s-5", "Look again.");
  run(5, "queued", "s-5", resume);
  // The operator's retry of a failed dispatch counts.
  run(6, "failed", "s-6", "Review the PR.");
  const retried = run(
    6,
    "queued",
    "s-6",
    "Your previous run failed: boom. Continue the task where you left off.\n\nThe task was:\n\nReview the PR.",
  );
  // Not a review.
  run(7, "queued", null, "Build it.", "IMPLEMENT");
  db.close();

  const store = new Store(path, {
    factory: stubFactorySeed,
    defaultBudgetUsd: 15,
  });
  t.after(() => store.close());
  assert.deepEqual(
    store.db
      .prepare("SELECT id FROM runs WHERE counts_review = 1 ORDER BY id")
      .all()
      .map((r) => r.id),
    [queued, running, resumed, retried],
  );
  // Stopped after the upgrade, the dispatch that counted gives its review back.
  store.markRunStarted(queued, "log");
  store.finishRun(queued, {
    status: "cancelled",
    result: null,
    error: "Stopped by the operator.",
    cost_usd: 0,
    num_turns: null,
    duration_ms: 0,
    session_id: null,
    log_path: "log",
  });
  assert.equal(store.item(1)?.review_count, 0);
});

test("migration 017 adds the factories' pause, running by default, and down restores version 16 keeping the limits", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 16),
  });
  const version16 = schema(db);
  db.exec(
    "INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (1, 5, 'now')",
  );

  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  // A factory with settings saved before the upgrade runs.
  assert.deepEqual(
    {
      ...db.prepare("SELECT budget_usd, paused_at FROM factory_settings").get(),
    },
    { budget_usd: 5, paused_at: null },
  );
  db.exec("UPDATE factory_settings SET paused_at = 'now'");

  assert.equal(migrateDown(db, 16), 16);
  assert.deepEqual(schema(db), version16);
  assert.deepEqual(
    { ...db.prepare("SELECT budget_usd FROM factory_settings").get() },
    { budget_usd: 5 },
  );
});

test("migration 018 adds the factories' recorded archive, none for existing factories, and down restores version 17", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 17),
  });
  const version17 = schema(db);

  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  // A move made before the upgrade recorded no archive.
  assert.deepEqual(
    { ...db.prepare("SELECT slug, archive_dir FROM factories").get() },
    { slug: stubFactorySeed().slug, archive_dir: null },
  );
  db.exec("UPDATE factories SET archive_dir = '/data/archive/factories/x'");

  assert.equal(migrateDown(db, 17), 17);
  assert.deepEqual(schema(db), version17);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM factories").get() as { n: number })
      .n,
    1,
  );
});

test("migration 019 adds the Spec rule, when_asked for existing factories and items, and down restores version 18", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 18),
  });
  const version18 = schema(db);
  db.exec(`
    INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (1, 5, 'now');
    INSERT INTO work_items (title, request, source, factory_id, budget_usd, created_at, updated_at)
    VALUES ('T', 'R', 'manual', 1, 15, 't', 't');`);

  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  // Saved settings have no rule (when_asked); the item keeps today's behaviour.
  assert.deepEqual(
    {
      ...db.prepare("SELECT budget_usd, spec_rule FROM factory_settings").get(),
    },
    { budget_usd: 5, spec_rule: null },
  );
  assert.deepEqual(
    { ...db.prepare("SELECT spec_rule, spec_requested FROM work_items").get() },
    { spec_rule: "when_asked", spec_requested: 0 },
  );
  // Only the three rules are stored.
  assert.throws(
    () => db.exec("UPDATE factory_settings SET spec_rule = 'sometimes'"),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => db.exec("UPDATE work_items SET spec_rule = 'sometimes'"),
    /CHECK constraint failed/,
  );
  db.exec(`UPDATE factory_settings SET spec_rule = 'always';
    UPDATE work_items SET spec_rule = 'never', spec_requested = 1;`);

  assert.equal(migrateDown(db, 18), 18);
  assert.deepEqual(schema(db), version18);
  assert.deepEqual(
    { ...db.prepare("SELECT budget_usd FROM factory_settings").get() },
    { budget_usd: 5 },
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM work_items").get() as { n: number })
      .n,
    1,
  );
});

test("migration 020 adds the Automation copy, empty for existing items, and down restores version 19", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 19),
  });
  const version19 = schema(db);
  db.exec(`
    INSERT INTO work_items (title, request, source, automation, factory_id, budget_usd, created_at, updated_at)
    VALUES ('T', 'R', 'schedule', 'nightly', 1, 15, 't', 't');`);

  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  // An existing item has no copy, so it renders the instructions found by name.
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT automation, automation_instructions, automation_display_name FROM work_items",
        )
        .get(),
    },
    {
      automation: "nightly",
      automation_instructions: null,
      automation_display_name: null,
    },
  );
  db.exec(
    "UPDATE work_items SET automation_instructions = 'Report', automation_display_name = 'Nightly'",
  );

  assert.equal(migrateDown(db, 19), 19);
  assert.deepEqual(schema(db), version19);
  assert.deepEqual(
    { ...db.prepare("SELECT title, automation FROM work_items").get() },
    { title: "T", automation: "nightly" },
  );
});

test("migration 021 adds the Handoff Gate checks, off for existing factories and [] for existing items, and down restores version 20", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 20),
  });
  const version20 = schema(db);
  db.exec(`
    INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (1, 5, 't');
    INSERT INTO work_items (title, request, source, factory_id, budget_usd, created_at, updated_at)
    VALUES ('T', 'R', 'manual', 1, 15, 't', 't');`);

  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT budget_usd, gate_review, gate_verification FROM factory_settings",
        )
        .get(),
    },
    { budget_usd: 5, gate_review: null, gate_verification: null },
  );
  // An item created before the change keeps the fixed gate alone.
  assert.deepEqual(
    { ...db.prepare("SELECT gate_checks FROM work_items").get() },
    { gate_checks: "[]" },
  );
  db.exec(`UPDATE factory_settings SET gate_review = 1, gate_verification = 1;
    UPDATE work_items SET gate_checks = '["review","verification"]';`);

  assert.equal(migrateDown(db, 20), 20);
  assert.deepEqual(schema(db), version20);
  assert.deepEqual(
    { ...db.prepare("SELECT budget_usd FROM factory_settings").get() },
    { budget_usd: 5 },
  );
  assert.deepEqual(
    { ...db.prepare("SELECT title FROM work_items").get() },
    { title: "T" },
  );
});

test("migration 022 adds the Slack channel, unset, and the notification switches, NULL (on), and down restores version 21", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 21),
  });
  const version21 = schema(db);
  db.exec(
    "INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (1, 5, 't')",
  );

  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(
    {
      ...db
        .prepare(
          "SELECT budget_usd, slack_channel, notify_approvals, notify_handoff, notify_paused FROM factory_settings",
        )
        .get(),
    },
    {
      budget_usd: 5,
      slack_channel: null,
      notify_approvals: null,
      notify_handoff: null,
      notify_paused: null,
    },
  );
  db.exec(
    "UPDATE factory_settings SET slack_channel = 'C1', notify_approvals = 0, notify_handoff = 1, notify_paused = 0",
  );

  assert.equal(migrateDown(db, 21), 21);
  assert.deepEqual(schema(db), version21);
  assert.deepEqual(
    { ...db.prepare("SELECT budget_usd FROM factory_settings").get() },
    { budget_usd: 5 },
  );
});

/** A database at version 22 whose newest factory (3) and newest items (4, 5) were deleted. */
function withFreedIds(path: string) {
  const db = new DatabaseSync(path);
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 22),
  });
  const factory = db.prepare(
    `INSERT INTO factories (slug, name, avatar_color, foreman_handle, definition_dir, definition_mode, created_at)
     VALUES (?, ?, '#000', ?, '/f', 'managed', 't')`,
  );
  const item = db.prepare(
    `INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
     VALUES (?, 'r', 'manual', 5, 't', 't', ?)`,
  );
  for (const slug of ["two", "three"]) factory.run(slug, slug, slug);
  for (const [title, factoryId] of [
    ["a", 1],
    ["b", 2],
    ["c", 2],
    ["d", 3],
    ["e", 3],
  ] as const)
    item.run(title, factoryId);
  db.exec(`
    INSERT INTO runs (item_id, role, agent, agent_type, harness, status, input, started_at)
      VALUES (2, 'implement', 'implement', 'agent', 'claude', 'succeeded', '{}', 't');
    INSERT INTO approvals (item_id, kind, prompt, created_at) VALUES (3, 'question', 'q', 't');
    INSERT INTO messages (item_id, author, body, created_at) VALUES (1, 'factory', 'm', 't');
    INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (2, 9, 't');
    DELETE FROM stage_transitions WHERE item_id IN (4, 5);
    DELETE FROM work_items WHERE factory_id = 3;
    DELETE FROM factories WHERE id = 3;
    INSERT INTO kv (key, value) VALUES ('cursor', '1');
    -- What a delete before this fix left behind.
    INSERT INTO kv (key, value) VALUES ('reflect:factory:3:unchecked', '1'), ('run-limit-told:5', '50');`);
  return db;
}

const rows = (db: DatabaseSync) =>
  Object.fromEntries(
    [
      "factories",
      "work_items",
      "runs",
      "approvals",
      "messages",
      "stage_transitions",
      "factory_settings",
      "kv",
    ].map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all()]),
  );

test("migration 023 keeps every row and id, and a deleted factory's or item's id is not handed out again", (t) => {
  const dir = tempDir(t);
  const db = withFreedIds(join(dir, "nakara.db"));
  t.after(() => db.close());
  const before = rows(db);
  // Without 023, SQLite would give the next factory 3 and the next item 4,
  // and they would inherit the keys left behind. Up to 024 only: a later
  // migration that adds a column changes the rows on purpose.
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 24) });
  assert.equal(schemaVersion(db), 24);
  assert.deepEqual(rows(db), before);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(schema(db), schemaAt(24));

  const store = new Store(join(dir, "nakara.db"), { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const next = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "four",
  });
  assert.equal(next.id, 4);
  const item = store.createItem({ title: "f", request: "r", source: "manual" });
  assert.equal(item.id, 6);
  // The stage trigger came back with the table.
  assert.deepEqual(
    store.db
      .prepare("SELECT to_stage FROM stage_transitions WHERE item_id = 6")
      .all()
      .map((r) => r.to_stage),
    ["intake"],
  );
  // A delete from now on frees no id either.
  store.repos.factories.deleteFactory(next.id);
  const after = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "five",
  });
  assert.equal(after.id, 5);
  store.db.exec("DELETE FROM stage_transitions WHERE item_id = 6");
  store.db.exec("DELETE FROM work_items WHERE id = 6");
  assert.equal(
    store.createItem({ title: "g", request: "r", source: "manual" }).id,
    7,
  );
});

test("migration 023 does not hand out an id that a child row or kv key shows was used", (t) => {
  const dir = tempDir(t);
  const db = withFreedIds(join(dir, "nakara.db"));
  t.after(() => db.close());
  db.exec(`
    PRAGMA foreign_keys = OFF;
    INSERT INTO kv (key, value) VALUES
      ('reach:7:pending', ''), ('reach:default', '[]'), ('reflect:factory:5:unchecked', '1'),
      ('run-limit-told:9', '50'), ('reflect:11:event', '3'), ('ci-wait:8', '1'),
      ('slack:thread:C1:1.2', '12'), ('tg:m:99', '{"item":13}'), ('tg:cursor', '500');
    INSERT INTO events (item_id, kind, payload, created_at) VALUES (10, 'work_received', '{}', 't');`);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 23) });
  const seq = Object.fromEntries(
    db
      .prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name")
      .all()
      .map((r) => [r.name, r.seq]),
  );
  assert.deepEqual(seq, { factories: 7, work_items: 13 });
});

test("migration 023 ignores malformed and oversized ids in kv keys and values, and completes", (t) => {
  const dir = tempDir(t);
  const db = withFreedIds(join(dir, "nakara.db"));
  t.after(() => db.close());
  const insert = db.prepare("INSERT INTO kv (key, value) VALUES (?, ?)");
  for (const [key, value] of [
    // Slack: only all digits, in range.
    ["slack:thread:C1:1", "999999999999999999999999x"],
    ["slack:thread:C1:2", "99999999999999999999999999"],
    ["slack:thread:C1:3", "9223372036854775807"],
    ["slack:thread:C1:4", "9007199254740993"],
    ["slack:thread:C1:5", "12abc"],
    ["slack:thread:C1:6", "-40"],
    ["slack:thread:C1:7", "1e9"],
    ["slack:thread:C1:8", "0"],
    ["slack:thread:C1:9", "007"],
    // Telegram: only a JSON integer, in range.
    ["tg:m:1", '{"item":"999999999999999999999999x"}'],
    ["tg:m:2", '{"item":"70"}'],
    ["tg:m:3", '{"item":71.5}'],
    ["tg:m:4", '{"item":72.0}'],
    ["tg:m:5", '{"item":1e9}'],
    ["tg:m:6", '{"item":99999999999999999999}'],
    ["tg:m:7", '{"item":9223372036854775807}'],
    ["tg:m:8", '{"item":-73}'],
    ["tg:m:9", "not json"],
    ["tg:m:10", '{"item":null}'],
    // Keys: an oversized or malformed id is no id.
    ["run-limit-told:99999999999999999999999", "50"],
    ["ci-wait:9223372036854775807", "1"],
    ["merge-submitted:12x", "u"],
    ["reach:99999999999999999999999:pending", ""],
    ["reach:00", "[]"],
  ] as const)
    insert.run(key, value);
  // A well-formed value of each kind still counts.
  insert.run("slack:thread:C1:10", "21");
  insert.run("tg:m:11", '{"item":22}');

  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 23) });
  assert.equal(schemaVersion(db), 23);
  const seq = Object.fromEntries(
    db
      .prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name")
      .all()
      .map((r) => [r.name, r.seq]),
  );
  // reflect:factory:3 and run-limit-told:5 from the fixture; 22 from tg:m:11.
  assert.deepEqual(seq, { factories: 3, work_items: 22 });
  const store = new Store(join(dir, "nakara.db"), { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  assert.equal(
    store.createItem({ title: "n", request: "r", source: "manual" }).id,
    23,
  );
});

test("migration 023 down restores version 22 with every row, and up again", (t) => {
  const dir = tempDir(t);
  const db = withFreedIds(join(dir, "nakara.db"));
  t.after(() => db.close());
  const version22 = schema(db);
  // Up to 024 only, as in the test above.
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 24) });
  db.exec(
    `INSERT INTO factories (slug, name, avatar_color, foreman_handle, definition_dir, definition_mode, created_at)
     VALUES ('four', 'four', '#000', 'four', '/f', 'managed', 't')`,
  );
  const before = rows(db);

  assert.equal(migrateDown(db, 22), 22);
  assert.deepEqual(schema(db), version22);
  assert.deepEqual(rows(db), before);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  // Foreign keys are as the connection had them.
  assert.equal(
    (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number })
      .foreign_keys,
    1,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_sequence").get()?.n,
    0,
  );

  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 24) });
  assert.deepEqual(rows(db), before);
  assert.deepEqual(schema(db), schemaAt(24));
});

test("migration 025 adds the Daily Budget and the runs_ended index, and down takes them away with nothing else", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 24),
  });
  db.exec(
    "INSERT INTO factory_settings (factory_id, budget_usd, updated_at) VALUES (1, 9, 't')",
  );
  const version24 = schema(db);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 25) });
  assert.equal(schemaVersion(db), 25);
  assert.equal(
    db.prepare("SELECT daily_budget_usd FROM factory_settings").get()
      ?.daily_budget_usd,
    null,
  );
  assert.ok(
    db
      .prepare("SELECT name FROM sqlite_master WHERE name = 'runs_ended'")
      .get(),
  );
  db.exec("UPDATE factory_settings SET daily_budget_usd = 5");
  assert.equal(migrateDown(db, 24), 24);
  assert.deepEqual(schema(db), version24);
  assert.deepEqual(rows(db), before);
});

test("migration 026 adds the scores table, one judgment per run and scorer, and down takes it away with nothing else", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 25),
  });
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1);
    INSERT INTO runs (item_id, role, agent, agent_type, harness, status, input, started_at)
      VALUES (1, 'agent', 'implement', 'IMPLEMENT', 'claude', 'succeeded', 'i', 't'),
             (1, 'agent', 'implement-proof', 'SCORE', 'claude', 'queued', 'i', 't');`);
  const version25 = schema(db);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 26) });
  assert.equal(schemaVersion(db), 26);
  const add = () =>
    db.exec(
      "INSERT INTO scores (item_id, run_id, score_run_id, scorer, agent, created_at) VALUES (1, 1, 2, 'implement-proof', 'implement', 't')",
    );
  add();
  assert.throws(add, /UNIQUE/);
  assert.equal(migrateDown(db, 25), 25);
  assert.deepEqual(schema(db), version25);
  assert.deepEqual(rows(db), before);
});

/** A database at version 26 with two factories, their items, and runs whose newest one was deleted. */
function at26(db: DatabaseSync) {
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 26),
  });
  db.exec(`
    INSERT INTO factories (slug, name, avatar_color, foreman_handle, definition_dir, definition_mode, created_at)
      VALUES ('two', 'two', '#000', 'two', '/f', 'managed', 't');
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1), ('b', 'r', 'manual', 5, 't', 't', 2);
    INSERT INTO runs (item_id, role, agent, agent_type, harness, status, input, cost_usd, started_at, ended_at)
      VALUES (1, 'agent', 'implement', 'IMPLEMENT', 'claude', 'succeeded', 'i', 1.5, 't', '2026-12-12T01:00:00Z'),
             (2, 'foreman', 'foreman', 'FOREMAN', 'claude', 'succeeded', 'i', 0.25, 't', '2026-12-12T02:00:00Z'),
             (2, 'agent', 'implement', 'IMPLEMENT', 'claude', 'failed', 'i', 0, 't', NULL);
    INSERT INTO evidence (item_id, run_id, criterion, file, created_at) VALUES (1, 1, 'c', 'a.png', 't');
    DELETE FROM runs WHERE id = 3;`);
}

test("migration 027 bills each run to its item's factory, keeps every row, id and index, and hands out no freed id", (t) => {
  const db = new DatabaseSync(join(tempDir(t), "nakara.db"));
  t.after(() => db.close());
  at26(db);
  const before = db
    .prepare("SELECT * FROM runs ORDER BY id")
    .all()
    .map((r) => ({ ...r }));
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 27) });
  assert.equal(schemaVersion(db), 27);
  assert.deepEqual(
    db
      .prepare(
        "SELECT id, item_id, conversation_id, factory_id FROM runs ORDER BY id",
      )
      .all()
      .map((r) => ({ ...r })),
    [
      { id: 1, item_id: 1, conversation_id: null, factory_id: 1 },
      { id: 2, item_id: 2, conversation_id: null, factory_id: 2 },
    ],
  );
  // Every other column kept its value.
  const kept = db
    .prepare("SELECT * FROM runs ORDER BY id")
    .all()
    .map(({ conversation_id: _c, factory_id: _f, ...rest }) => rest);
  assert.deepEqual(kept, before);
  assert.deepEqual(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE tbl_name = 'runs' AND type = 'index' ORDER BY name",
      )
      .all()
      .map((r) => r.name),
    [
      "runs_agent",
      "runs_conversation",
      "runs_ended",
      "runs_factory_ended",
      "runs_item",
      "runs_status",
    ],
  );
  // The evidence still points at its run, and run 3's id stays used.
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.exec(
    "INSERT INTO runs (item_id, factory_id, role, agent, agent_type, harness, status, input, started_at) VALUES (1, 1, 'agent', 'a', 'IMPLEMENT', 'claude', 'queued', 'i', 't')",
  );
  assert.equal(db.prepare("SELECT max(id) AS id FROM runs").get()?.id, 4);
});

test("migration 027 lets a run belong to a Work Item or a Conversation, never both or neither", (t) => {
  const db = new DatabaseSync(join(tempDir(t), "nakara.db"));
  t.after(() => db.close());
  at26(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 27) });
  db.exec(
    "INSERT INTO conversations (factory_id, title, created_at, updated_at) VALUES (NULL, 'Home', 't', 't')",
  );
  const insert = (item: number | null, conversation: number | null) =>
    db
      .prepare(
        "INSERT INTO runs (item_id, conversation_id, factory_id, role, agent, agent_type, harness, status, input, started_at) VALUES (?, ?, 1, 'foreman', 'foreman', 'FOREMAN', 'claude', 'queued', 'i', 't')",
      )
      .run(item, conversation);
  insert(null, 1);
  insert(1, null);
  assert.throws(() => insert(1, 1), /CHECK/);
  assert.throws(() => insert(null, null), /CHECK/);
  // Only a Foreman's message names a factory.
  const message = (author: string, factory: number | null) =>
    db
      .prepare(
        "INSERT INTO conversation_messages (conversation_id, author, factory_id, body, created_at) VALUES (1, ?, ?, 'b', 't')",
      )
      .run(author, factory);
  message("operator", null);
  message("foreman", 2);
  assert.throws(() => message("foreman", null), /CHECK/);
  assert.throws(() => message("operator", 1), /CHECK/);
  assert.throws(() => message("agent", null), /CHECK/);
});

test("migration 027 down restores version 26 with every Work Item run, losing only Conversations and their turns", (t) => {
  const db = new DatabaseSync(join(tempDir(t), "nakara.db"));
  t.after(() => db.close());
  at26(db);
  const version26 = schema(db);
  const before = rows(db);
  const seq = sequences(db).runs;
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 27) });
  db.exec(`
    INSERT INTO conversations (factory_id, title, created_at, updated_at) VALUES (2, 'Ask', 't', 't');
    INSERT INTO runs (conversation_id, factory_id, role, agent, agent_type, harness, status, input, started_at)
      VALUES (1, 2, 'foreman', 'foreman', 'FOREMAN', 'claude', 'succeeded', 'i', 't');
    INSERT INTO conversation_messages (conversation_id, author, factory_id, run_id, body, created_at)
      VALUES (1, 'operator', NULL, NULL, 'q', 't'), (1, 'foreman', 2, 4, 'a', 't');`);
  assert.equal(migrateDown(db, 26), 26);
  assert.deepEqual(schema(db), version26);
  assert.deepEqual(rows(db), before);
  // The turn's id stays handed out.
  assert.equal(sequences(db).runs, Math.max(seq, 4));
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 27) });
  assert.equal(schemaVersion(db), 27);
});

test("migration 028 links a Work Item to the Conversation it was made from, and its down only drops the link", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 27),
  });
  const version27 = schema(db);
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1);`);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 28) });
  assert.equal(schemaVersion(db), 28);
  db.exec(`
    INSERT INTO conversations (factory_id, title, created_at, updated_at) VALUES (1, 'c', 't', 't');
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id, conversation_id)
      VALUES ('b', 'r', 'conversation', 5, 't', 't', 1, 1);`);
  assert.deepEqual(
    db
      .prepare("SELECT title, conversation_id FROM work_items ORDER BY id")
      .all()
      .map((r) => ({ ...r })),
    [
      { title: "a", conversation_id: null },
      { title: "b", conversation_id: 1 },
    ],
  );
  // Back to the rows before (its stage trigger logged the new item too).
  db.exec(`
    DELETE FROM stage_transitions WHERE item_id = (SELECT id FROM work_items WHERE title = 'b');
    DELETE FROM work_items WHERE title = 'b';
    DELETE FROM conversations;`);
  assert.equal(migrateDown(db, 27), 27);
  assert.deepEqual(schema(db), version27);
  assert.deepEqual(rows(db), before);
});

test("migration 029 lets a Work Item wait for another, and its down only drops the link", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 28),
  });
  const version28 = schema(db);
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1);`);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 29) });
  assert.equal(schemaVersion(db), 29);
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id, waits_for)
      VALUES ('b', 'r', 'manual', 5, 't', 't', 1, 1);`);
  assert.deepEqual(
    db
      .prepare("SELECT title, waits_for FROM work_items ORDER BY id")
      .all()
      .map((r) => ({ ...r })),
    [
      { title: "a", waits_for: null },
      { title: "b", waits_for: 1 },
    ],
  );
  db.exec(`
    DELETE FROM stage_transitions WHERE item_id = (SELECT id FROM work_items WHERE title = 'b');
    DELETE FROM work_items WHERE title = 'b';`);
  assert.equal(migrateDown(db, 28), 28);
  assert.deepEqual(schema(db), version28);
  assert.deepEqual(rows(db), before);
});

test("migration 030 lets a message carry meta, and its down only drops it", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 29),
  });
  const version29 = schema(db);
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1);
    INSERT INTO messages (item_id, author, body, created_at) VALUES (1, 'factory', 'm', 't');`);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 30) });
  assert.equal(schemaVersion(db), 30);
  db.exec(
    `INSERT INTO messages (item_id, author, body, created_at, meta) VALUES (1, 'factory', 'Routed', 't', '{"routed":{}}');`,
  );
  assert.deepEqual(
    db
      .prepare("SELECT body, meta FROM messages ORDER BY id")
      .all()
      .map((r) => ({ ...r })),
    [
      { body: "m", meta: null },
      { body: "Routed", meta: '{"routed":{}}' },
    ],
  );
  db.exec("DELETE FROM messages WHERE body = 'Routed';");
  assert.equal(migrateDown(db, 29), 29);
  assert.deepEqual(schema(db), version29);
  assert.deepEqual(rows(db), before);
});

/**
 * A database at version 23 whose factory 2, with the newest messages,
 * approvals, events and runs, was deleted, and whose newest evidence was
 * deleted by hand.
 */
function withFreedRows(path: string) {
  const db = new DatabaseSync(path);
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 23),
  });
  db.exec(`
    INSERT INTO factories (slug, name, avatar_color, foreman_handle, definition_dir, definition_mode, created_at)
      VALUES ('two', 'two', '#000', 'two', '/f', 'managed', 't');
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1), ('b', 'r', 'manual', 5, 't', 't', 2);
    INSERT INTO runs (item_id, role, agent, agent_type, harness, status, input, started_at)
      VALUES (1, 'implement', 'implement', 'agent', 'claude', 'succeeded', '{}', 't'),
             (2, 'implement', 'implement', 'agent', 'claude', 'succeeded', '{}', 't');
    INSERT INTO approvals (item_id, kind, prompt, created_at) VALUES (1, 'question', 'q', 't'), (2, 'spec', 's', 't');
    INSERT INTO messages (item_id, author, body, created_at) VALUES (1, 'factory', 'm', 't'), (2, 'factory', 'm', 't');
    INSERT INTO events (item_id, kind, payload, created_at) VALUES (1, 'work_received', '{}', 't'), (2, 'work_received', '{}', 't');
    INSERT INTO evidence (item_id, run_id, criterion, file, created_at) VALUES (1, 1, 'c', 'a.png', 't'), (1, 1, 'c', 'b.png', 't');
    INSERT INTO learnings (item_id, run_id, lines, mistake, created_at) VALUES (1, 1, 'l', 'm', 't');
    DELETE FROM evidence WHERE id = 2;
    DELETE FROM approvals WHERE item_id = 2;
    DELETE FROM messages WHERE item_id = 2;
    DELETE FROM events WHERE item_id = 2;
    DELETE FROM runs WHERE item_id = 2;
    DELETE FROM stage_transitions WHERE item_id = 2;
    DELETE FROM work_items WHERE factory_id = 2;
    DELETE FROM factories WHERE id = 2;`);
  return db;
}

// The runs columns migrations 027 and 034 add, and the messages column 030
// adds, are left out: they have their own tests.
const freedRows = (db: DatabaseSync) =>
  Object.fromEntries(
    ["messages", "approvals", "evidence", "runs", "events", "learnings"].map(
      (t) => [
        t,
        db
          .prepare(`SELECT * FROM ${t} ORDER BY 1`)
          .all()
          .map((row) => {
            // Migration 030's message meta, likewise.
            if (t === "messages") {
              const { meta: _m, ...kept } = row;
              return kept;
            }
            if (t !== "runs") return row;
            const {
              conversation_id: _c,
              factory_id: _f,
              attempt: _a,
              session_cost_usd: _s,
              ...kept
            } = row;
            return kept;
          }),
      ],
    ),
  );

const sequences = (db: DatabaseSync) =>
  Object.fromEntries(
    db
      .prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name")
      .all()
      .map((r) => [r.name, r.seq]),
  );

test("migration 024 keeps every row, id and foreign key, and a deleted row's id is not handed out again", (t) => {
  const dir = tempDir(t);
  const db = withFreedRows(join(dir, "nakara.db"));
  t.after(() => db.close());
  const before = freedRows(db);
  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(freedRows(db), before);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(schema(db), freshSchema());
  // evidence and learnings still refer to runs.
  for (const child of ["evidence", "learnings"])
    assert.ok(
      db
        .prepare(`PRAGMA foreign_key_list(${child})`)
        .all()
        .some((k) => k.table === "runs"),
    );
  // Nothing in the database shows the deleted rows, so each starts after its rows.
  assert.deepEqual(sequences(db), {
    approvals: 1,
    // From 037, whose table has no rows here.
    conversation_files: 0,
    events: 1,
    evidence: 1,
    factories: 2,
    messages: 1,
    runs: 1,
    work_items: 2,
  });
  // From now on a delete frees no id.
  const store = new Store(join(dir, "nakara.db"), { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  store.addMessage(1, "factory", "n");
  assert.equal(store.lastMessageId(), 2);
  store.db.exec("DELETE FROM messages WHERE id = 2");
  store.addMessage(1, "factory", "n");
  assert.equal(store.lastMessageId(), 3);
  const approval = store.addApproval(1, "question", "q", null);
  store.db.prepare("DELETE FROM approvals WHERE id = ?").run(approval);
  assert.equal(store.addApproval(1, "question", "q", null), approval + 1);
});

test("migration 024 starts each sequence after the ids the relay cursors, kv keys and child rows show were used", (t) => {
  const dir = tempDir(t);
  const db = withFreedRows(join(dir, "nakara.db"));
  t.after(() => db.close());
  db.exec(`
    PRAGMA foreign_keys = OFF;
    INSERT INTO kv (key, value) VALUES
      ('slack:cursor', '40'), ('tg:cursor', '41'), ('slack:evidence', '30'),
      ('tg:approval:7', '100'), ('slack:approval:8', '1'), ('slack:reject:9', '1'),
      ('reflect:1:event', '12'), ('reflect:factory:1:unchecked', '99');
    INSERT INTO evidence (item_id, run_id, criterion, file, created_at) VALUES (1, 20, 'c', 'c.png', 't');
    INSERT INTO learnings (item_id, run_id, lines, mistake, status, created_at) VALUES (1, 21, 'l', 'm', 'approved', 't');`);
  migrate(db, { defaultBudgetUsd: 15 });
  assert.deepEqual(sequences(db), {
    approvals: 9,
    // From 037, whose table has no rows here.
    conversation_files: 0,
    events: 12,
    evidence: 30,
    factories: 2,
    messages: 41,
    runs: 21,
    work_items: 2,
  });
});

test("migration 024 ignores malformed and oversized relay cursors, and completes", (t) => {
  const dir = tempDir(t);
  const db = withFreedRows(join(dir, "nakara.db"));
  t.after(() => db.close());
  db.exec(`INSERT INTO kv (key, value) VALUES
    ('slack:cursor', '99999999999999999999999'), ('tg:cursor', '12abc'),
    ('slack:evidence', '9223372036854775807'), ('tg:approval:x1', '1'),
    ('reflect:1:event', '-4')`);
  migrate(db, { defaultBudgetUsd: 15 });
  assert.equal(schemaVersion(db), MIGRATIONS.length);
  assert.deepEqual(sequences(db), {
    approvals: 1,
    // From 037, whose table has no rows here.
    conversation_files: 0,
    events: 1,
    evidence: 1,
    factories: 2,
    messages: 1,
    runs: 1,
    work_items: 2,
  });
});

test("migration 024 down restores version 23 with every row, and up again", (t) => {
  const dir = tempDir(t);
  const db = withFreedRows(join(dir, "nakara.db"));
  t.after(() => db.close());
  const version23 = schema(db);
  db.exec("INSERT INTO kv (key, value) VALUES ('tg:cursor', '5')");
  migrate(db, { defaultBudgetUsd: 15 });
  db.exec(
    "INSERT INTO messages (item_id, author, body, created_at) VALUES (1, 'factory', 'm', 't')",
  );
  const before = freedRows(db);
  assert.equal(before.messages?.at(-1)?.id, 6);

  assert.equal(migrateDown(db, 23), 23);
  assert.deepEqual(schema(db), version23);
  assert.deepEqual(freedRows(db), before);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  // 023's tables keep their sequences; 024's are gone with their AUTOINCREMENT.
  assert.deepEqual(sequences(db), { factories: 2, work_items: 2 });

  migrate(db, { defaultBudgetUsd: 15 });
  assert.deepEqual(freedRows(db), before);
  assert.deepEqual(schema(db), freshSchema());
  assert.equal(sequences(db).messages, 6);
});

test("migration 031 adds a Conversation's title source (given for Nakara posts and web /report or command threads), archive time and read mark, and its down only drops them", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 30),
  });
  const version30 = schema(db);
  db.exec(`
    INSERT INTO conversations (factory_id, title, created_at, updated_at) VALUES
      (1, 'halo', 't', 't'), (NULL, 'Daily digest', 't', 't'), (1, 'empty', 't', 't');
    INSERT INTO conversation_messages (conversation_id, author, factory_id, body, created_at) VALUES
      (1, 'operator', NULL, 'halo', 't'), (1, 'foreman', 1, 'Hi', 't'),
      (2, 'nakara', NULL, 'digest', 't'), (2, 'operator', NULL, 'thanks', 't');
    UPDATE conversations SET last_message_id = 2 WHERE id = 1;
    UPDATE conversations SET last_message_id = 4 WHERE id = 2;
    -- Started in the web composer with /report and with /inbox (#146, #181):
    -- the Operator's command, then Nakara's answer naming it.
    INSERT INTO conversations (factory_id, title, created_at, updated_at) VALUES
      (1, 'Report', 't', 't'), (NULL, 'Inbox', 't', 't'),
      -- Not given: a held notice after a question, a command a Foreman
      -- answered, Nakara's answer without meta, and a later /report.
      (1, 'Status?', 't', 't'), (1, '/work keep it small', 't', 't'),
      (1, '/inbox', 't', 't'), (1, 'What is open?', 't', 't');
    INSERT INTO conversation_messages (conversation_id, author, factory_id, body, meta, created_at) VALUES
      (4, 'operator', NULL, '/report', NULL, 't'),
      (4, 'nakara', NULL, 'Report', '{"report":{"factories":[]}}', 't'),
      (4, 'foreman', 1, 'Anything else?', NULL, 't'),
      (5, 'operator', NULL, '/inbox', NULL, 't'),
      (5, 'nakara', NULL, 'Nothing waits.', '{"command":"inbox"}', 't'),
      (6, 'operator', NULL, 'Status?', NULL, 't'),
      (6, 'nakara', NULL, 'Held.', '{"held":1}', 't'),
      (7, 'operator', NULL, '/work keep it small', NULL, 't'),
      (7, 'foreman', 1, 'Offered.', NULL, 't'),
      (8, 'operator', NULL, '/inbox', NULL, 't'),
      (8, 'nakara', NULL, 'Stopped.', NULL, 't'),
      (9, 'operator', NULL, 'What is open?', NULL, 't'),
      (9, 'operator', NULL, '/report', NULL, 't'),
      (9, 'nakara', NULL, 'Report', '{"report":{}}', 't');`);
  const conversations = () =>
    db
      .prepare("SELECT * FROM conversations ORDER BY id")
      .all()
      .map((r) => ({ ...r }));
  const before = rows(db);
  const kept = conversations();
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 31) });
  assert.equal(schemaVersion(db), 31);
  assert.deepEqual(
    db
      .prepare(
        "SELECT id, title_source, archived_at, read_message_id FROM conversations ORDER BY id",
      )
      .all()
      .map((r) => ({ ...r })),
    [
      // Began with the Operator's message: it may get an auto-title.
      { id: 1, title_source: "message", archived_at: null, read_message_id: 2 },
      // Began with Nakara's post: its title was given.
      { id: 2, title_source: "given", archived_at: null, read_message_id: 4 },
      { id: 3, title_source: "message", archived_at: null, read_message_id: 0 },
      { id: 4, title_source: "given", archived_at: null, read_message_id: 0 },
      { id: 5, title_source: "given", archived_at: null, read_message_id: 0 },
      { id: 6, title_source: "message", archived_at: null, read_message_id: 0 },
      { id: 7, title_source: "message", archived_at: null, read_message_id: 0 },
      { id: 8, title_source: "message", archived_at: null, read_message_id: 0 },
      { id: 9, title_source: "message", archived_at: null, read_message_id: 0 },
    ],
  );
  assert.throws(
    () => db.exec("UPDATE conversations SET title_source = 'guess'"),
    /CHECK/,
  );
  db.exec(
    "UPDATE conversations SET title_source = 'auto', archived_at = 't', read_message_id = 1 WHERE id = 1",
  );
  assert.equal(migrateDown(db, 30), 30);
  assert.deepEqual(schema(db), version30);
  assert.deepEqual(rows(db), before);
  // Every Conversation stays, as it was before the upgrade.
  assert.deepEqual(conversations(), kept);
});

test("migration 037 keeps every attachment, its id and its indexes, and never hands a freed or copied id out again (#237, V1, V2)", (t) => {
  const dir = tempDir(t);
  const db = new DatabaseSync(join(dir, "nakara.db"));
  t.after(() => db.close());
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 36),
  });
  const version36 = schema(db);
  db.exec(`
    INSERT INTO conversations (factory_id, title, created_at, updated_at) VALUES (1, 'a', 't', 't');
    INSERT INTO conversation_messages (conversation_id, author, body, created_at) VALUES (1, 'operator', 'a', 't');
    INSERT INTO conversation_files (id, conversation_id, message_id, name, kind, mime, bytes, sha256, source, created_at) VALUES
      (1, 1, 1, 'a.png', 'image', 'image/png', 1, 'x', 'web', 't'),
      (3, NULL, NULL, 'b.txt', 'text', 'text/plain', 2, 'y', 'slack', 't');
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id) VALUES ('w', 'w', 'manual', 1, 't', 't', 1);
    INSERT INTO work_item_files (item_id, file_id, name, kind, mime, bytes) VALUES (1, 9, 'gone.png', 'image', 'image/png', 1);`);
  const files = () =>
    db.prepare("SELECT * FROM conversation_files ORDER BY id").all();
  const indexes = () =>
    db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'conversation_files' ORDER BY name",
      )
      .all();
  const before = files();
  const indexed = indexes();
  assert.equal(indexed.length, 2);
  const upTo37 = {
    defaultBudgetUsd: 15,
    migrations: MIGRATIONS.slice(0, 37),
  };
  assert.equal(migrate(db, upTo37), 37);
  assert.deepEqual(files(), before);
  assert.deepEqual(indexes(), indexed);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(schema(db), schemaAt(37));

  // Its messages still take their files with them, and the next id is new.
  db.exec("PRAGMA foreign_keys = ON; DELETE FROM conversation_messages");
  assert.deepEqual(
    files().map((r) => r.id),
    [3],
  );
  const insert = () =>
    db
      .prepare(
        "INSERT INTO conversation_files (name, kind, mime, bytes, sha256, source, created_at) VALUES ('n', 'text', 't', 1, 'z', 'web', 't')",
      )
      .run().lastInsertRowid;
  assert.equal(insert(), 10);
  db.exec("DELETE FROM conversation_files WHERE id = 10");
  assert.equal(insert(), 11);

  const kept = files();
  assert.equal(migrateDown(db, 36), 36);
  assert.deepEqual(schema(db), version36);
  assert.deepEqual(files(), kept);
  migrate(db, upTo37);
  assert.deepEqual(files(), kept);
});

test("migration 041 lets a Work Item keep its repository plan, and its down only drops it", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 40),
  });
  const version40 = schema(db);
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 't', 't', 1);`);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 41) });
  assert.equal(schemaVersion(db), 41);
  assert.equal(
    db.prepare("SELECT repository_plan FROM work_items").get()?.repository_plan,
    null,
  );
  db.exec("UPDATE work_items SET repository_plan = '{}'");
  assert.equal(migrateDown(db, 40), 40);
  assert.deepEqual(schema(db), version40);
  assert.deepEqual(rows(db), before);
});

test("migration 042 leaves merges with admin rights off, and its down only drops the switch", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 41),
  });
  const version41 = schema(db);
  db.exec(
    "INSERT INTO factory_settings (factory_id, updated_at) VALUES (1, 't')",
  );
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 42) });
  assert.equal(
    db.prepare("SELECT admin_merge FROM factory_settings").get()?.admin_merge,
    null,
  );
  assert.equal(migrateDown(db, 41), 41);
  assert.deepEqual(schema(db), version41);
});

test("migration 043 adds the rules checks, and its down drops them and their settings", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 42),
  });
  const version42 = schema(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 43) });
  db.exec(`
    INSERT INTO rules_checks (factory_id, status, harness, started_at) VALUES (1, 'done', 'claude', 't');
    INSERT INTO rules_proposals (check_id, factory_id, repo, field, value, evidence, strength, status, created_at)
      VALUES (1, 1, 'o/r', 'setup', '[]', '[]', 'guess', 'waiting', 't');`);
  assert.equal(migrateDown(db, 42), 42);
  assert.deepEqual(schema(db), version42);
});

test("migration 044 makes each run's cost its own, and its down gives the session totals back", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
    migrations: MIGRATIONS.slice(0, 43),
  });
  const version43 = schema(db);
  db.exec(`
    INSERT INTO work_items (title, request, source, budget_usd, cost_usd, created_at, updated_at, factory_id)
      VALUES ('a', 'r', 'manual', 5, 13.5, 't', 't', 1);`);
  const add = db.prepare(
    `INSERT INTO runs (item_id, factory_id, role, agent, agent_type, harness, session_id, status, input, cost_usd, error, started_at)
     VALUES (1, 1, 'agent', 'a', 'IMPLEMENT', ?, ?, ?, 'i', ?, ?, 't')`,
  );
  add.run("claude", "s", "succeeded", 2, null);
  add.run("claude", "s", "succeeded", 3, null);
  // Stopped: an estimate of its own, which the session's total never held.
  add.run("claude", "s", "cancelled", 0.5, "Stopped");
  add.run("claude", "s", "failed", 4, "Run ended with error_max_budget_usd.");
  add.run("claude", "other", "succeeded", 1, null);
  // Not claude: each run reports its own cost.
  add.run("pi", "p", "succeeded", 1, null);
  add.run("pi", "p", "succeeded", 2, null);
  const before = rows(db);
  migrate(db, { defaultBudgetUsd: 15, migrations: MIGRATIONS.slice(0, 44) });
  assert.deepEqual(
    db
      .prepare("SELECT cost_usd, session_cost_usd AS total FROM runs")
      .all()
      .map((r) => [r.cost_usd, r.total]),
    [
      [2, 2],
      [1, 3],
      [0.5, null],
      [1, 4],
      [1, 1],
      [1, null],
      [2, null],
    ],
  );
  assert.equal(
    db.prepare("SELECT cost_usd FROM work_items").get()?.cost_usd,
    8.5,
  );
  assert.equal(migrateDown(db, 43), 43);
  assert.deepEqual(schema(db), version43);
  assert.deepEqual(rows(db), before);
});

/** A database at `version` for migration 045's tests, and what fills it. */
function linkedAt(version: 44 | 45) {
  const db = new DatabaseSync(":memory:");
  const upTo = (n: number) =>
    migrate(db, {
      defaultBudgetUsd: 15,
      factory: stubFactorySeed,
      migrations: MIGRATIONS.slice(0, n),
    });
  upTo(version);
  const item = (state: { merged?: boolean; stage?: string } = {}) =>
    Number(
      db
        .prepare(
          `INSERT INTO work_items (title, request, source, budget_usd, created_at, updated_at, factory_id, stage, pr_merged, attempts, repository_plan)
           VALUES ('t', 'r', 'manual', 5, 't', 't', 1, ?, ?, 3, '{"p":1}')`,
        )
        .run(state.stage ?? "intake", state.merged ? 1 : 0).lastInsertRowid,
    );
  const event = (id: number, kind: string, payload: string, at: string) =>
    db
      .prepare(
        "INSERT INTO events (item_id, kind, payload, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, kind, payload, at);
  const link = (id: number, other: number, released: string | null = null) =>
    db
      .prepare(
        "INSERT INTO work_item_links (item_id, waits_for_id, released_at) VALUES (?, ?, ?)",
      )
      .run(id, other, released);
  const links = () =>
    db
      .prepare(
        "SELECT item_id, waits_for_id, closed_told_at, released_at FROM work_item_links ORDER BY item_id, waits_for_id",
      )
      .all()
      .map((r) => Object.values(r));
  const waitsFor = (id: number) =>
    db.prepare("SELECT waits_for FROM work_items WHERE id = ?").get(id)
      ?.waits_for;
  return { db, upTo, item, event, link, links, waitsFor };
}

/** Migration 029's hold, as the release before migration 045 reads it. */
const OLD_HELD = `SELECT w.id FROM work_items w JOIN work_items o ON o.id = w.waits_for
  WHERE w.stage NOT IN ('complete','cancelled')
    AND o.pr_merged = 0 AND o.stage NOT IN ('complete','cancelled')
  ORDER BY w.id`;
/** The links that release acts on: it starts these when \`merged\`, and asks about the rest. */
const OLD_DUE = `SELECT w.id, o.pr_merged AS merged
  FROM work_items w JOIN work_items o ON o.id = w.waits_for
  WHERE w.stage NOT IN ('complete','cancelled')
    AND (o.pr_merged = 1 OR o.stage IN ('complete','cancelled'))
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.item_id = w.id
      AND e.kind IN ('dependency_merged','dependency_closed')
      AND json_extract(e.payload, '$.waitsFor') = o.id)
  ORDER BY w.id`;

test("migration 045 up copies waiting, released and told links, and reads malformed events as not told", () => {
  const { db, upTo, item, event, links } = linkedAt(44);
  const merged = item({ merged: true });
  const open = item();
  const cancelled = item({ stage: "cancelled" });
  const waits = (other: number) => {
    const id = item();
    db.prepare("UPDATE work_items SET waits_for = ? WHERE id = ?").run(
      other,
      id,
    );
    return id;
  };
  const waiting = waits(open);
  const released = waits(merged);
  event(released, "dependency_merged", `{"waitsFor":${merged}}`, "t1");
  const told = waits(cancelled);
  event(told, "dependency_closed", `{"waitsFor":${cancelled}}`, "t2");
  const garbled = waits(merged);
  for (const payload of [
    "{",
    "{}",
    `{"waitsFor":"${merged}"}`,
    `{"waitsFor":"${merged}x"}`,
    `{"waitsFor":${merged}.5}`,
    `{"waitsFor":99999999999999999999}`,
  ])
    event(garbled, "dependency_merged", payload, "t3");
  const itself = waits(0);
  db.prepare("UPDATE work_items SET waits_for = id WHERE id = ?").run(itself);
  // Asked about in an earlier rollback: it is asked about again.
  event(itself, "dependency_closed", '{"waitsFor":0}', "t4");

  upTo(45);
  assert.deepEqual(links(), [
    [waiting, open, null, null],
    [released, merged, null, "t1"],
    [told, cancelled, "t2", null],
    [garbled, merged, null, null],
    [itself, 0, null, null],
  ]);
});

test("migration 045 down keeps one link, and gives an item it cannot express a link to itself, which the older release never starts", () => {
  const { db, upTo, item, event, link, links, waitsFor } = linkedAt(45);
  const merged = item({ merged: true });
  const merged2 = item({ merged: true });
  const open = item();
  const open2 = item();
  const cancelled = item({ stage: "cancelled" });
  const waits = (released: string | null, ...others: number[]) => {
    const id = item();
    for (const other of others) link(id, other, released);
    return id;
  };
  const one = waits("t", merged);
  event(one, "dependency_merged", `{"waitsFor":${merged}}`, "t");
  const wentOn = waits("t", merged);
  const several = waits("t", merged, merged2);
  event(several, "dependency_merged", `{"waitsFor":${merged2}}`, "t");
  const allMerged = waits(null, merged, merged2);
  // Told of one that closed and merged later: the older release would not
  // hear of that one again, so it gets the other.
  const toldOnce = waits(null, merged, merged2);
  event(toldOnce, "dependency_closed", `{"waitsFor":${merged}}`, "t");
  db.prepare(
    "UPDATE work_item_links SET closed_told_at = 't' WHERE item_id = ? AND waits_for_id = ?",
  ).run(toldOnce, merged);
  const oneOpen = waits(null, merged, open);
  const oneClosed = waits(null, merged, cancelled);
  const twoOpen = waits(null, open, open2);
  const openAndClosed = waits(null, open, cancelled);
  const gone = waits(null, merged, 9_999);
  const none = item();
  const items = db.prepare("SELECT COUNT(*) AS n FROM work_items").get()?.n;

  assert.equal(migrateDown(db, 44), 44);
  assert.deepEqual(schema(db), schemaAt(44));
  assert.deepEqual(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM work_items WHERE attempts = 3 AND repository_plan = '{\"p\":1}'",
      )
      .get()?.n,
    items,
  );
  assert.equal(waitsFor(one), merged);
  assert.equal(waitsFor(wentOn), null);
  assert.equal(waitsFor(several), null);
  assert.equal(waitsFor(allMerged), merged);
  assert.equal(waitsFor(toldOnce), merged2);
  assert.equal(waitsFor(oneOpen), open);
  assert.equal(waitsFor(oneClosed), cancelled);
  assert.equal(waitsFor(twoOpen), twoOpen);
  assert.equal(waitsFor(openAndClosed), openAndClosed);
  assert.equal(waitsFor(gone), gone);
  assert.equal(waitsFor(none), null);

  // The older release holds these, starts only those whose links all merged,
  // and asks about the one whose only unmerged dependency closed.
  const ids = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((r) => Object.values(r));
  assert.deepEqual(ids(OLD_HELD), [
    [oneOpen],
    [twoOpen],
    [openAndClosed],
    [gone],
  ]);
  assert.deepEqual(ids(OLD_DUE), [
    [allMerged, 1],
    [toldOnce, 1],
    [oneClosed, 0],
  ]);
  // Even once one of its two dependencies merges there.
  db.prepare("UPDATE work_items SET pr_merged = 1 WHERE id = ?").run(open);
  assert.ok(ids(OLD_HELD).some(([id]) => id === twoOpen));

  // Upgraded again, the lost links are one that closed: the Operator is asked.
  upTo(45);
  for (const id of [twoOpen, openAndClosed, gone])
    assert.deepEqual(
      links().filter(([item]) => item === id),
      [[id, 0, null, null]],
    );
});
