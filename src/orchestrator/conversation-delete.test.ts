import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { DELETED, TG_DELETED } from "../intake/conversation-keys.ts";
import {
  fileName,
  filesDir,
  itemFilesDir,
  storePending,
} from "../runner/attachments.ts";
import { conversationDirs, internalDir } from "../runner/workspace.ts";
import { Logger } from "../telemetry/log.ts";
import { Metrics } from "../telemetry/metrics.ts";
import { makeConversationWorkItems } from "../web/conversation-work.ts";
import {
  deleteConversation,
  finishDeletes,
  previewDelete,
} from "./conversation-delete.ts";
import { FactoryRegistry } from "./registry.ts";

const TABLES = [
  "conversations",
  "conversation_messages",
  "conversation_files",
  "runs",
] as const;

/** A registry over two factories whose scheduler never runs, with its files in a temporary folder. */
async function fixture(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-delete-"));
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const docs = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "docs",
    name: "Docs",
    foreman_handle: "docs",
    definition_dir: "docs",
  });
  const lines: string[] = [];
  const registry = new FactoryRegistry(
    store,
    loadConfig({
      NAKARA_DATA_DIR: dataDir,
      NAKARA_BACKUP_DIR: join(dataDir, "backups"),
    }),
    {
      log: new Logger({ write: (l) => lines.push(l), secrets: [] }),
      metrics: new Metrics(),
    },
  );
  registry.pump = async () => {};
  for (const f of registry.factories) f.pump = async () => {};
  t.after(async () => {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const { workDir } = registry.config;
  const main = store.repos.factories.defaultFactory();
  const talks = store.repos.conversations;

  /** A turn of `factoryId` that ended now with an answer, and its folder on disk. */
  const answered = (id: number, factoryId: number, costUsd = 0.5) => {
    const turn = store.repos.runs.createConversationTurn({
      conversation_id: id,
      factory_id: factoryId,
      agent: "foreman",
      harness: "claude",
      model: null,
      input: "",
      session_id: null,
    });
    end(turn.id, costUsd);
    talks.addMessage(id, {
      author: "foreman",
      factoryId,
      runId: turn.id,
      body: "Answer.",
    });
    onDisk(id, factoryId);
    return turn.id;
  };
  const end = (runId: number, costUsd = 0) =>
    store.repos.runs.finishRun(runId, {
      status: "succeeded",
      result: "ok",
      error: null,
      cost_usd: costUsd,
      num_turns: 1,
      duration_ms: 1,
      session_id: null,
      log_path: null,
    });
  const onDisk = (id: number, factoryId: number) => {
    const { root, internal } = conversationDirs(workDir, id, factoryId);
    for (const dir of [root, join(internal, "logs")])
      mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, "checkout"), "shared");
    writeFileSync(join(internal, "logs", "run.jsonl"), "{}");
  };
  const attach = async (id: number, name = "shot.log") => {
    const file = await storePending(store, workDir, {
      name,
      bytes: new TextEncoder().encode("bytes"),
      source: "web",
    });
    assert.ok("id" in file);
    const message = talks.addMessage(id, { author: "operator", body: "See" });
    store.repos.conversationFiles.attach([file.id], id, message.id);
    return { ...file, path: join(filesDir(workDir), fileName(file.id, name)) };
  };
  const start = (factoryId: number | null, text = "Hi") =>
    talks.start(factoryId, text).conversation.id;
  const last = (id: number) => talks.conversation(id)?.last_message_id ?? 0;
  const remove = (id: number, seen = last(id)) =>
    deleteConversation(registry, id, seen);
  /** Every row that names the Conversation, by table. */
  const rows = (id: number) =>
    Object.fromEntries(
      TABLES.map((table) => [
        table,
        store.db
          .prepare(
            `SELECT * FROM ${table} WHERE ${table === "conversations" ? "id" : "conversation_id"} = ?`,
          )
          .all(id),
      ]),
    );
  const counts = (id: number) =>
    Object.values(rows(id)).map((found) => found.length);
  const kv = () =>
    Object.fromEntries(
      (
        store.db.prepare("SELECT key, value FROM kv ORDER BY key").all() as {
          key: string;
          value: string;
        }[]
      )
        // The lock of this Nakara, not state of a Conversation.
        .filter((r) => r.key !== "instance")
        .map((r) => [r.key, r.value]),
    );
  const consistent = () =>
    assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
  return {
    store,
    registry,
    workDir,
    main,
    docs,
    talks,
    answered,
    end,
    attach,
    start,
    last,
    remove,
    rows,
    counts,
    kv,
    consistent,
    lines,
  };
}

const DELETE_MARKER = "conversation-delete:";

test("deletes a Home Conversation with its messages, files, turns of two factories and title run, and nothing of another (V4, V5)", async (t) => {
  const f = await fixture(t);
  const id = f.start(null);
  assert.equal(id, 1);
  f.answered(id, f.main.id);
  f.answered(id, f.docs.id);
  const file = await f.attach(id);
  const title = f.store.repos.runs.createTitleRun({
    conversation_id: id,
    factory_id: f.main.id,
    agent: "foreman",
    harness: "claude",
    model: null,
    input: "",
    log_path: null,
  });
  f.end(title.id);
  // Conversation 12's folder starts with the same digit.
  let other = 0;
  while (other < 12) other = f.start(null);
  f.answered(other, f.main.id);
  const kept = await f.attach(other);
  const before = f.rows(other);
  assert.deepEqual(f.counts(id), [1, 4, 1, 3]);

  f.talks.archive(id);
  assert.deepEqual(await f.remove(id), { ok: true });

  assert.deepEqual(f.counts(id), [0, 0, 0, 0]);
  f.consistent();
  assert.deepEqual(f.rows(other), before);
  assert.equal(existsSync(file.path), false);
  assert.ok(existsSync(kept.path));
  const dir = (factory: number, conversation = id) =>
    conversationDirs(f.workDir, conversation, factory);
  for (const factory of [f.main.id, f.docs.id]) {
    assert.equal(existsSync(join(dir(factory).internal, "..")), false);
    assert.ok(existsSync(join(dir(factory).root, "checkout")));
  }
  assert.ok(existsSync(join(dir(f.main.id, other).internal, "logs")));
  assert.deepEqual(f.store.repos.kv.kvKeys(DELETE_MARKER), []);
});

test("a folder a deleted factory left goes too, though no run names it", async (t) => {
  const f = await fixture(t);
  const id = f.start(null);
  const left = conversationDirs(f.workDir, id, 99).internal;
  mkdirSync(left, { recursive: true });
  f.talks.archive(id);
  assert.ok((await f.remove(id)).ok);
  assert.equal(existsSync(join(left, "..")), false);
});

test("no id of a deleted Conversation, message, run or file is handed out again (V6)", async (t) => {
  const f = await fixture(t);
  const make = async () => {
    const id = f.start(f.main.id);
    const run = f.answered(id, f.main.id);
    const file = await f.attach(id);
    return { id, message: f.last(id), run, file: file.id };
  };
  const first = await make();
  f.talks.archive(first.id);
  assert.ok((await f.remove(first.id)).ok);
  const second = await make();
  for (const key of ["id", "message", "run", "file"] as const)
    assert.ok(second[key] > first[key], key);
});

test("a Work Item made from it stays, with its files and its transcript, without the link (V7)", async (t) => {
  const f = await fixture(t);
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const id = f.start(f.main.id, "Imports fail at night");
  const file = await f.attach(id);
  const made = await makeConversationWorkItems(f.registry, id, {
    title: "Retry imports",
    request: "Retry twice.",
    repo: null,
    spec: false,
    linked: [],
  });
  assert.ok(made.ok);
  const item = made.item.id;
  f.talks.archive(id);
  assert.equal(previewDelete(f.registry, { id }).workItems, 1);
  assert.ok((await f.remove(id)).ok);

  assert.equal(f.store.item(item)?.conversation_id, null);
  const [copy] = f.store.repos.conversationFiles.ofItem(item);
  assert.equal(copy?.file_id, file.id);
  assert.equal(
    readFileSync(
      join(
        itemFilesDir(internalDir(f.workDir, item)),
        fileName(file.id, file.name),
      ),
      "utf8",
    ),
    "bytes",
  );
  const received = f.store.events(item).find((e) => e.kind === "work_received");
  assert.match(received?.payload ?? "", /Imports fail at night/);
  f.consistent();
});

test("refused, with nothing changed: not archived, answered since, a queued or running run of any role, work in memory (V8)", async (t) => {
  const f = await fixture(t);
  const turn = (id: number) =>
    f.store.repos.runs.createConversationTurn({
      conversation_id: id,
      factory_id: f.main.id,
      agent: "foreman",
      harness: "claude",
      model: null,
      input: "",
      session_id: null,
    });
  const cases: [string, (id: number) => unknown, RegExp][] = [
    ["not_archived", (id) => f.talks.unarchive(id), /Only an archived/],
    [
      "changed",
      (id) => f.talks.addMessage(id, { author: "nakara", body: "New" }),
      /got a new message/,
    ],
    ["busy", (id) => turn(id), /^A Foreman is still working/],
    [
      "busy",
      (id) => f.store.markRunStarted(turn(id).id, "/tmp/log"),
      /^A Foreman is still working/,
    ],
    [
      "busy",
      (id) =>
        f.store.repos.runs.createTitleRun({
          conversation_id: id,
          factory_id: f.main.id,
          agent: "foreman",
          harness: "claude",
          model: null,
          input: "",
          log_path: null,
        }),
      /^A Foreman is still working/,
    ],
    [
      "busy",
      (id) => f.registry.conversationHolds.hold(id),
      /^Nakara is still finishing work/,
    ],
  ];
  for (const [reason, change, message] of cases) {
    const id = f.start(f.main.id);
    f.answered(id, f.main.id);
    const file = await f.attach(id);
    f.talks.archive(id);
    const seen = f.last(id);
    change(id);
    const before = [f.rows(id), f.kv()];
    const result = await f.remove(id, seen);
    assert.ok(!result.ok);
    assert.equal(result.reason, reason);
    assert.match(result.message, message);
    assert.deepEqual([f.rows(id), f.kv()], before);
    assert.ok(existsSync(file.path));
  }
  const gone = await f.remove(9999, 1);
  assert.ok(!gone.ok && gone.reason === "not_found");
});

test("holds are counted, and each release counts once", async (t) => {
  const { conversationHolds: holds } = (await fixture(t)).registry;
  const [first, second] = [holds.hold(1), holds.hold(1)];
  first();
  first();
  assert.ok(holds.held(1));
  second();
  assert.equal(holds.held(1), false);
});

test("the Slack and Telegram state goes, a marker without content stays, and another Conversation's is untouched (V9)", async (t) => {
  const f = await fixture(t);
  const bind = (id: number, thread: string, telegram: number) => {
    const message = f.last(id);
    const own = {
      [`slack:conversation:${id}`]: JSON.stringify({
        channel: "C1",
        ts: thread,
      }),
      [`slack:answer:${id}`]: "9.1",
      [`tg:answer:${id}`]: String(telegram),
      [`slack:files-scope:C1:${thread}`]: "1",
      [`slack:made:${message}`]: "7",
      [`tg:made:${message}`]: "7",
      [`slack:talk:C1:${thread}`]: String(id),
      [`tg:m:${telegram}`]: JSON.stringify({ conversation: id }),
    };
    for (const [key, value] of Object.entries(own)) f.store.setKv(key, value);
    return own;
  };
  const [id, other] = [f.start(f.main.id), f.start(f.main.id)];
  bind(id, "100.1", 501);
  const kept = {
    ...bind(other, "200.1", 502),
    "slack:made-item:7": "1",
    "slack:seen:C1:100.1": "1",
    // A Work Item's message whose id is the Conversation's.
    "tg:m:503": JSON.stringify({ item: id }),
    "tg:m:504": "not json",
  };
  for (const [key, value] of Object.entries(kept)) f.store.setKv(key, value);
  for (const key of ["slack:conversations", "tg:conversations"])
    f.store.setKv(
      key,
      JSON.stringify({ [id]: f.last(id), [other]: f.last(other) }),
    );
  f.store.setKv("tg:last", JSON.stringify({ conversation: id, at: 1 }));
  const bound = { [other]: f.last(other) };
  f.talks.archive(id);
  assert.equal(previewDelete(f.registry, { id }).chat, true);
  assert.ok((await f.remove(id)).ok);

  assert.deepEqual(f.kv(), {
    ...kept,
    "slack:talk:C1:100.1": DELETED,
    "tg:m:501": TG_DELETED,
    "slack:conversations": JSON.stringify(bound),
    "tg:conversations": JSON.stringify(bound),
    "tg:last": "",
  });

  // tg:last stays when it names another Conversation.
  const last = JSON.stringify({ conversation: other, at: 1 });
  f.store.setKv("tg:last", last);
  const third = f.start(f.main.id);
  f.talks.archive(third);
  assert.equal(previewDelete(f.registry, { id: third }).chat, false);
  assert.ok((await f.remove(third)).ok);
  assert.equal(f.store.getKv("tg:last"), last);
});

test("when the disk refuses, the delete stands and its marker stays; finishDeletes completes it (V10)", async (t) => {
  const f = await fixture(t);
  const id = f.start(f.main.id);
  f.answered(id, f.main.id);
  const file = await f.attach(id);
  // A folder where the file was: rm without `recursive` refuses it.
  await rm(file.path);
  mkdirSync(file.path);
  f.talks.archive(id);
  assert.deepEqual(await f.remove(id), { ok: true });
  assert.deepEqual(f.counts(id), [0, 0, 0, 0]);
  const marker = `${DELETE_MARKER}${id}`;
  assert.deepEqual(JSON.parse(f.store.getKv(marker) ?? ""), {
    files: [fileName(file.id, file.name)],
  });
  assert.ok(
    f.lines.some(
      (l) =>
        l.includes("conversation.delete_cleanup_failed") &&
        l.includes(`"conversation_id":${id}`),
    ),
  );
  assert.equal(await finishDeletes(f.registry), 0);
  assert.ok(f.store.getKv(marker));

  // As after a crash: the bytes are there, only the marker says to remove them.
  await rm(file.path, { recursive: true });
  writeFileSync(file.path, "bytes");
  const internal = conversationDirs(f.workDir, id, f.main.id).internal;
  mkdirSync(internal, { recursive: true });
  assert.equal(await finishDeletes(f.registry), 1);
  assert.equal(existsSync(file.path), false);
  assert.equal(existsSync(join(internal, "..")), false);
  assert.equal(f.store.getKv(marker), undefined);
});

test("finishDeletes works from markers only: files and folders of no known Conversation stay", async (t) => {
  const f = await fixture(t);
  const stray = conversationDirs(f.workDir, 77, f.main.id).internal;
  mkdirSync(stray, { recursive: true });
  assert.equal(await finishDeletes(f.registry), 0);
  assert.ok(existsSync(stray));
});

test("today's spend drops by what the deleted turns cost today, as the preview says; a Work Item's cost stays (V11)", async (t) => {
  const f = await fixture(t);
  const { runs } = f.store.repos;
  const day = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const item = f.store.createItem({
    title: "W",
    request: "W",
    source: "manual",
  });
  f.store.db
    .prepare("UPDATE work_items SET cost_usd = 3 WHERE id = ?")
    .run(item.id);
  const id = f.start(null);
  f.answered(id, f.main.id, 0.8);
  f.answered(id, f.docs.id, 0.4);
  const yesterday = f.answered(id, f.docs.id, 5);
  f.store.db
    .prepare("UPDATE runs SET ended_at = ? WHERE id = ?")
    .run(new Date(Date.parse(day) - 1000).toISOString(), yesterday);
  const other = f.start(f.main.id);
  f.answered(other, f.main.id, 0.1);
  f.talks.archive(id);
  assert.deepEqual(
    previewDelete(f.registry, { id }).spentToday.map((s) => [s.factory, s.usd]),
    [
      [f.main.slug, 0.8],
      ["docs", 0.4],
    ],
  );
  assert.ok((await f.remove(id)).ok);
  assert.ok(Math.abs(runs.spentSince(f.main.id, day) - 0.1) < 1e-9);
  assert.equal(runs.spentSince(f.docs.id, day), 0);
  assert.equal(f.store.item(item.id)?.cost_usd, 3);
});
