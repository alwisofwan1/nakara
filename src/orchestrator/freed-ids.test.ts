import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { filesDir, storePending } from "../runner/attachments.ts";
import { FactoryRegistry } from "./registry.ts";
import { Logger } from "../telemetry/log.ts";
import { sweepFreedIds } from "./freed-ids.ts";

test("an attachment's id that only its bytes on disk show is not handed out again (#237, V3)", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-freed-files-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = loadConfig({
    NAKARA_DATA_DIR: dataDir,
    NAKARA_BACKUP_DIR: join(dataDir, "backups"),
    NAKARA_GITHUB_MIRROR: "false",
  });
  await mkdir(filesDir(config.workDir), { recursive: true });
  for (const name of ["20-a.png", "x-b.png", "0099-c.png"])
    await writeFile(join(filesDir(config.workDir), name), "bytes");
  const store = new Store(join(dataDir, "nakara.db"), {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
  });
  t.after(() => store.close());
  const registry = new FactoryRegistry(store, config);
  await registry.start();
  const next = await storePending(store, config.workDir, {
    name: "next.txt",
    bytes: new TextEncoder().encode("next"),
    source: "web",
  });
  assert.ok("id" in next);
  assert.equal(next.id, 21);
  await registry.drain(1000);
});

test("the startup sweep reserves the ids folders show, and removes only the state of factories and items that are gone", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-freed-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workDir = join(dataDir, "work");
  const store = new Store(join(dataDir, "nakara.db"), {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
  });
  t.after(() => store.close());
  const factory = store.repos.factories.defaultFactory().id;
  const item = store.createItem({ title: "a", request: "r", source: "manual" });
  // A deleted factory 9 left its applied copy, and deleted items 30 and 40 their folders.
  for (const dir of [
    join(dataDir, "applied", String(factory)),
    join(dataDir, "applied", "9"),
    join(workDir, "item-30.nakara"),
    join(workDir, "item-40.home"),
    join(workDir, "item-x"),
    // Malformed and oversized names are no ids: not counted, not removed.
    join(workDir, "item-99999999999999999999999.nakara"),
    join(workDir, "item-9007199254740993"),
    join(workDir, "item-0050"),
    join(dataDir, "applied", "99999999999999999999999"),
    join(dataDir, "applied", "12x"),
    join(dataDir, "applied", "007"),
  ])
    await mkdir(dir, { recursive: true });
  const kept = [
    `reach:${factory}`,
    `reach:${factory}:pending`,
    "reach:default",
    `reflect:factory:${factory}:unchecked`,
    `run-limit-told:${item.id}`,
    `reflect:${item.id}:event`,
    `ci-wait:${item.id}`,
    `pr-feedback:${item.id}`,
    "tg:cursor",
    "run-limit-told:99999999999999999999999",
    "ci-wait:9007199254740993",
    "reach:12x",
    "reach:007",
  ];
  const removed = [
    "reach:9",
    "reach:9:repos",
    "reflect:factory:9:unchecked",
    "run-limit-told:30",
    "reflect:30:event",
    "pr-closed:30:https://github.com/acme/a/pull/1",
    "slack:item:30",
    "merge-submitted:31",
    "pr-feedback:30",
  ];
  for (const key of [...kept, ...removed]) store.setKv(key, "1");

  const lines: string[] = [];
  await sweepFreedIds(
    store,
    { dataDir, workDir },
    new Logger({ write: (line) => lines.push(line), secrets: [] }),
  );

  for (const key of kept) assert.equal(store.getKv(key), "1", key);
  for (const key of removed) assert.equal(store.getKv(key), undefined, key);
  assert.ok(existsSync(join(dataDir, "applied", String(factory))));
  assert.equal(existsSync(join(dataDir, "applied", "9")), false);
  for (const name of ["99999999999999999999999", "12x", "007"])
    assert.ok(existsSync(join(dataDir, "applied", name)), name);
  // The item folders keep their logs.
  assert.ok(existsSync(join(workDir, "item-30.nakara")));
  const logged = lines.map((l) => JSON.parse(l));
  assert.ok(logged.every((l) => l.event === "startup.stale_state_removed"));
  assert.deepEqual(
    logged.map((l) => l.key ?? l.path).sort(),
    [...removed, join(dataDir, "applied", "9")].sort(),
  );
  // Ids the folders show are not handed out.
  assert.equal(
    store.repos.factories.createFactory({ ...stubFactorySeed(), slug: "new" })
      .id,
    10,
  );
  assert.equal(
    store.createItem({ title: "b", request: "r", source: "manual" }).id,
    41,
  );

  // A second sweep finds nothing, and never lowers the next id.
  lines.length = 0;
  await sweepFreedIds(
    store,
    { dataDir, workDir },
    new Logger({ write: (line) => lines.push(line), secrets: [] }),
  );
  assert.deepEqual(lines, []);
  assert.equal(
    store.createItem({ title: "c", request: "r", source: "manual" }).id,
    42,
  );
});
