import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { removeHostSessions } from "../harness/claude-sessions.ts";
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
  removeStaleIndexes,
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
  const answered = (
    id: number,
    factoryId: number,
    costUsd = 0.5,
    session: string | null = null,
  ) => {
    const turn = store.repos.runs.createConversationTurn({
      conversation_id: id,
      factory_id: factoryId,
      agent: "foreman",
      harness: "claude",
      model: null,
      input: "",
      session_id: null,
    });
    end(turn.id, costUsd, session);
    talks.addMessage(id, {
      author: "foreman",
      factoryId,
      runId: turn.id,
      body: "Answer.",
    });
    onDisk(id, factoryId);
    return turn.id;
  };
  const end = (runId: number, costUsd = 0, session: string | null = null) =>
    store.repos.runs.finishRun(runId, {
      status: "succeeded",
      result: "ok",
      error: null,
      cost_usd: costUsd,
      num_turns: 1,
      duration_ms: 1,
      session_id: session,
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
  /** What a dialog opened now would send back. */
  const seen = (id: number) => ({
    lastMessageId: last(id),
    archivedAt: talks.conversation(id)?.archived_at ?? "",
  });
  const remove = (id: number, shown = seen(id)) =>
    deleteConversation(registry, id, shown);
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
    onDisk,
    attach,
    start,
    last,
    seen,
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
    [
      "rearchived",
      (id) => {
        f.talks.unarchive(id);
        f.talks.archive(id);
      },
      /brought back and archived again/,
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
    const seen = f.seen(id);
    change(id);
    const before = [f.rows(id), f.kv()];
    const result = await f.remove(id, seen);
    assert.ok(!result.ok);
    assert.equal(result.reason, reason);
    assert.match(result.message, message);
    assert.deepEqual([f.rows(id), f.kv()], before);
    assert.ok(existsSync(file.path));
  }
  const gone = await f.remove(9999);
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
    sessions: [],
  });
  assert.ok(
    f.lines.some(
      (l) =>
        l.includes("conversation.delete_cleanup_failed") &&
        l.includes(`"marker":"${marker}"`),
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

test("a marker no delete would write removes nothing and stays (#237)", async (t) => {
  const f = await fixture(t);
  // Beside conversation-files/, in it, and what every Conversation shares.
  const outside = join(f.workDir, "sentinel");
  mkdirSync(filesDir(f.workDir), { recursive: true });
  writeFileSync(outside, "keep");
  const inside = join(filesDir(f.workDir), "77-keep.log");
  writeFileSync(inside, "keep");
  const alive = f.start(null);
  const file = await f.attach(alive);
  f.onDisk(alive, f.main.id);
  f.onDisk(7, f.main.id);
  const shared = join(conversationDirs(f.workDir, 7, f.main.id).root, "x");
  writeFileSync(shared, "keep");
  const good = { files: [] as string[], sessions: [] as string[] };
  const bad: [string, string][] = [
    ["7", JSON.stringify({ ...good, files: ["../sentinel"] })],
    ["7", JSON.stringify({ ...good, files: ["1-x/../../sentinel"] })],
    ["7", JSON.stringify({ ...good, files: [".."] })],
    ["7", JSON.stringify({ ...good, files: ["1-a\u0000b"] })],
    ["7", JSON.stringify({ ...good, files: [77] })],
    ["7", JSON.stringify({ ...good, files: ["77-keep.log", "keep.log"] })],
    ["7", JSON.stringify({ ...good, sessions: ["../../sentinel"] })],
    // Another Conversation's file, by a name that is well formed.
    ["7", JSON.stringify({ ...good, files: [`${file.id}-${file.name}`] })],
    ["7", JSON.stringify({ files: [] })],
    ["7", "[]"],
    ["7", "not json"],
    // Ids that Number() would turn into 7, 0 or another.
    ...["07", " 7", "7.0", "0x7", "7e0", "+7", "0", "", "7-1", "-7"].map(
      (id): [string, string] => [id, JSON.stringify(good)],
    ),
    // It still exists, as after a restore.
    [String(alive), JSON.stringify(good)],
  ];
  for (const [id, value] of bad) {
    const key = `${DELETE_MARKER}${id}`;
    f.store.setKv(key, value);
    assert.equal(await finishDeletes(f.registry), 0, `${key} ${value}`);
    assert.equal(f.store.getKv(key), value);
    f.store.repos.kv.deleteKv(key);
    for (const path of [
      outside,
      inside,
      file.path,
      shared,
      conversationDirs(f.workDir, 7, f.main.id).internal,
      conversationDirs(f.workDir, alive, f.main.id).internal,
    ])
      assert.ok(existsSync(path), `${path} after ${key} ${value}`);
  }
});

test("cleanup and the transcript sweep follow no link (#237)", async (t) => {
  const f = await fixture(t);
  const dir = join(f.workDir, "conversations");
  const elsewhere = join(f.workDir, "elsewhere");
  const index = (at: string, ...path: string[]) => {
    mkdirSync(join(at, ...path), { recursive: true });
    const file = join(at, ...path, "conversations.json");
    writeFileSync(file, "keep");
    return file;
  };
  // What each link points at has just the shape the sweep looks for.
  const kept = [
    index(elsewhere, "whole", "internal", "turn-1"),
    index(elsewhere, "internal", "turn-1"),
    index(elsewhere, "turn"),
    // Not a Conversation's own folder.
    index(dir, "factory-1", "internal", "turn-1"),
    index(dir, "21-1", "internal", "other"),
  ];
  const stale = index(dir, "21-1", "internal", "turn-1");
  mkdirSync(join(dir, "22-1"));
  const link = (to: string, ...path: string[]) =>
    symlinkSync(join(elsewhere, to), join(dir, ...path));
  link("whole", "20-1");
  link("internal", "22-1", "internal");
  link("turn", "21-1", "internal", "turn-2");
  await removeStaleIndexes(f.workDir);
  assert.equal(existsSync(stale), false);
  for (const file of kept) assert.ok(existsSync(file), file);

  // A delete removes the link among its folders, not what it points at.
  let id = 0;
  while (id < 20) id = f.start(null);
  f.talks.archive(id);
  assert.ok((await f.remove(id)).ok);
  assert.throws(() => lstatSync(join(dir, "20-1")));
  for (const file of kept) assert.ok(existsSync(file), file);
});

const uuid = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;

/** The operator's own Claude folder, but in a temporary home. */
async function hostStore(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "nakara-delete-home-"));
  const saved = process.env.HOME;
  process.env.HOME = home;
  t.after(async () => {
    process.env.HOME = saved;
    await rm(home, { recursive: true, force: true });
  });
  return join(home, ".claude");
}

test("the Claude sessions its runs recorded leave the host's store, by a retry too; every other stays (#237)", async (t) => {
  const f = await fixture(t);
  const claude = await hostStore(t);
  const put = (path: string) => {
    mkdirSync(join(claude, path, ".."), { recursive: true });
    writeFileSync(join(claude, path), "x");
  };
  /** All a session leaves, as the CLI lays it out. */
  const leave = (session: string, project = "-work-root") => {
    put(`projects/${project}/${session}.jsonl`);
    put(`projects/${project}/${session}/subagents/agent-1.jsonl`);
    put(`session-env/${session}/env`);
    put(`file-history/${session}/1`);
    put(`todos/${session}-agent-${session}.json`);
    put(`debug/${session}.txt`);
  };
  const files = () =>
    readdirSync(claude, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort();
  const id = f.start(null);
  const other = f.start(null);
  f.answered(id, f.main.id, 0, uuid(1));
  f.answered(id, f.docs.id, 0, uuid(2));
  f.answered(other, f.main.id, 0, uuid(3));
  // The Operator's own session, one that Nakara did not record, the login.
  leave(uuid(3));
  leave(uuid(4), "-home-operator");
  put(".credentials.json");
  put("settings.json");
  put(`projects/-work-root/${uuid(1)}0.jsonl`);
  const kept = files();
  leave(uuid(1));
  leave(uuid(2), "-work-other");

  // The disk refuses once: a folder stands where the attachment was.
  const attached = await f.attach(id);
  f.talks.archive(id);
  await rm(attached.path);
  mkdirSync(attached.path);
  assert.ok((await f.remove(id)).ok);
  assert.deepEqual(
    JSON.parse(f.store.getKv(`${DELETE_MARKER}${id}`) ?? "").sessions.sort(),
    [uuid(1), uuid(2)],
  );
  // Its rows are gone: only the marker knows them now.
  assert.deepEqual(f.counts(id), [0, 0, 0, 0]);
  await rm(attached.path, { recursive: true });
  assert.equal(await finishDeletes(f.registry), 1);
  assert.deepEqual(files(), kept);
});

test("a session another run still names stays, whether it did at the delete or only by the retry (#237)", async (t) => {
  const f = await fixture(t);
  const claude = await hostStore(t);
  const project = join(claude, "projects", "-work-root");
  mkdirSync(project, { recursive: true });
  for (const n of [1, 2, 3, 4])
    writeFileSync(join(project, `${uuid(n)}.jsonl`), "x");
  const id = f.start(null);
  const other = f.start(null);
  for (const n of [1, 2, 3, 4]) f.answered(id, f.main.id, 0, uuid(n));
  // Another Conversation's run has the first, a Work Item's foreman the second.
  f.answered(other, f.main.id, 0, uuid(1));
  const item = f.store.createItem({
    title: "Go",
    request: "Go",
    source: "manual",
  });
  f.store.updateItem(item.id, { foreman_session: uuid(2) });

  const attached = await f.attach(id);
  f.talks.archive(id);
  await rm(attached.path);
  mkdirSync(attached.path);
  assert.ok((await f.remove(id)).ok);
  const marker = `${DELETE_MARKER}${id}`;
  assert.deepEqual(JSON.parse(f.store.getKv(marker) ?? "").sessions.sort(), [
    uuid(3),
    uuid(4),
  ]);
  // Before the retry, a run elsewhere takes up the third.
  f.answered(other, f.main.id, 0, uuid(3));
  await rm(attached.path, { recursive: true });
  assert.equal(await finishDeletes(f.registry), 1);
  assert.deepEqual(
    readdirSync(project).sort(),
    [1, 2, 3].map((n) => `${uuid(n)}.jsonl`),
  );
});

test("a link in the host's Claude folder is not followed (#237)", async (t) => {
  const claude = await hostStore(t);
  const elsewhere = join(claude, "..", "elsewhere");
  const put = (...path: string[]) => {
    const file = join(...path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "keep");
    return file;
  };
  const kept = [put(elsewhere, "projects", "-p", `${uuid(1)}.jsonl`)];
  mkdirSync(claude);
  symlinkSync(join(elsewhere, "projects"), join(claude, "projects"));
  for (const name of [
    "session-env",
    "file-history",
    "tasks",
    "todos",
    "debug",
  ]) {
    kept.push(put(elsewhere, name, uuid(1), "sentinel"));
    symlinkSync(join(elsewhere, name), join(claude, name));
  }
  await removeHostSessions([uuid(1)]);
  for (const file of kept) assert.ok(existsSync(file), file);

  // Nor a link among the projects; a real one beside it is cleaned.
  await rm(join(claude, "projects"));
  const own = put(claude, "projects", "-own", `${uuid(1)}.jsonl`);
  symlinkSync(
    join(elsewhere, "projects", "-p"),
    join(claude, "projects", "-p"),
  );
  await removeHostSessions([uuid(1)]);
  assert.equal(existsSync(own), false);
  for (const file of kept) assert.ok(existsSync(file), file);
});

test("the totals leave out the busy Conversations, which are counted apart (#237)", async (t) => {
  const f = await fixture(t);
  const [free, busy] = [f.start(f.main.id), f.start(f.main.id)];
  // The busy one has the only file, all the spend, the Work Item and the chat.
  f.answered(busy, f.main.id, 0.9);
  await f.attach(busy);
  const item = f.store.createItem({
    title: "W",
    request: "W",
    source: "manual",
  });
  f.store.db
    .prepare("UPDATE work_items SET conversation_id = ? WHERE id = ?")
    .run(busy, item.id);
  f.store.setKv(`slack:conversation:${busy}`, "{}");
  for (const id of [free, busy]) f.talks.archive(id);
  const release = f.registry.conversationHolds.hold(busy);
  const { conversations, ...totals } = previewDelete(f.registry, {
    factoryId: f.main.id,
  });
  assert.deepEqual(
    new Map(conversations.map((c) => [c.id, c.busy])),
    new Map([
      [free, false],
      [busy, true],
    ]),
  );
  assert.deepEqual(totals, {
    messages: 1,
    files: 0,
    workItems: 0,
    spentToday: [],
    chat: false,
  });
  release();
  const { messages, files, workItems, spentToday, chat } = previewDelete(
    f.registry,
    { factoryId: f.main.id },
  );
  assert.deepEqual(
    [messages, files, workItems, spentToday.map((x) => ({ ...x })), chat],
    [4, 1, 1, [{ factory: f.main.slug, usd: 0.9 }], true],
  );
});

test("two archivings never share a time, in one millisecond or when the clock steps back (#237)", async (t) => {
  const f = await fixture(t);
  const id = f.start(null);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const archive = () => {
    f.talks.archive(id);
    return f.seen(id).archivedAt;
  };
  const seen = [archive()];
  f.talks.unarchive(id);
  seen.push(archive());
  t.mock.timers.setTime(Date.now() - 60_000);
  f.talks.unarchive(id);
  seen.push(archive());
  assert.deepEqual([...new Set(seen)].sort(), seen);
  const refused = await f.remove(id, {
    ...f.seen(id),
    archivedAt: seen[0] ?? "",
  });
  assert.ok(!refused.ok && refused.reason === "rearchived");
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
