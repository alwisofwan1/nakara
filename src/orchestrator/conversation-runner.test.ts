import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { loadConfig } from "../config.ts";
import { type ConversationMessage, Store } from "../db.ts";
import { Logger } from "../telemetry/log.ts";
import { Metrics } from "../telemetry/metrics.ts";
import { Factory } from "./factory.ts";
import { FactoryRegistry } from "./registry.ts";
import {
  CONVERSATION_TOOLS,
  conversationPrompt,
  TRANSCRIPT_MESSAGES,
} from "./conversation-runner.ts";

const message = (
  id: number,
  author: ConversationMessage["author"],
  body: string,
  factoryId: number | null = null,
): ConversationMessage => ({
  id,
  conversation_id: 1,
  author,
  factory_id: factoryId,
  run_id: null,
  body,
  meta: null,
  created_at: "t",
});

const slugs = new Map([
  [1, "nakara"],
  [2, "harbor"],
]);

test("a fresh session reads the latest messages, each speaker named", () => {
  const messages = [
    message(1, "operator", "What is open?"),
    message(2, "foreman", "Two items.", 1),
    message(3, "foreman", "None here.", 2),
    message(4, "nakara", "Stopped."),
    message(5, "operator", "And stuck?"),
  ];
  const prompt = conversationPrompt(messages, slugs, 1, false);
  assert.match(prompt, /^Operator:\nWhat is open\?/);
  assert.match(prompt, /You:\nTwo items\./);
  assert.match(prompt, /Foreman of harbor:\nNone here\./);
  assert.match(prompt, /Nakara:\nStopped\./);
  assert.match(prompt, /And stuck\?\n\nAnswer the Operator's last message\.$/);
});

test("a fresh session of a long Conversation says how many messages it skips", () => {
  const messages = Array.from({ length: TRANSCRIPT_MESSAGES + 5 }, (_, i) =>
    message(i + 1, "operator", `m${i + 1}`),
  );
  const prompt = conversationPrompt(messages, slugs, 1, false);
  assert.match(prompt, /^\[5 earlier messages are not shown\.\]/);
  assert.doesNotMatch(prompt, /\bm5\b/);
  assert.match(prompt, /\bm6\b/);
});

test("a resumed session reads only what came after its own last reply", () => {
  const messages = [
    message(1, "operator", "First"),
    message(2, "foreman", "Mine", 1),
    message(3, "foreman", "Harbor's", 2),
    message(4, "operator", "Next"),
  ];
  const prompt = conversationPrompt(messages, slugs, 1, true);
  assert.doesNotMatch(prompt, /First|Mine/);
  assert.match(prompt, /^Foreman of harbor:\nHarbor's\n\nOperator:\nNext/);
});

/** A factory whose foreman is a fake claude: it records its argv and prompt, then prints `transcript`. */
async function fixture(
  t: TestContext,
  transcript: string,
  { host = true }: { host?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (host) {
    process.env.NAKARA_ALLOW_HOST_FOREMAN = "1";
    t.after(() => delete process.env.NAKARA_ALLOW_HOST_FOREMAN);
  }
  const out = join(dir, "out.jsonl");
  writeFileSync(out, transcript);
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/argv'\ncat > '${dir}/stdin'\ncat '${out}'\n`,
    { mode: 0o755 },
  );
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const lines: string[] = [];
  const factory = new Factory(
    store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: fake,
    }),
    {
      log: new Logger({
        level: "info",
        write: (l) => lines.push(l),
        secrets: [],
      }),
      metrics: new Metrics(),
    },
  );
  factory.pump = async () => {};
  assert.ok((await factory.reloadDefinition()).ok);
  // No checkouts: they would clone from GitHub (readOnlyCheckouts has its own test).
  const def = factory.definition;
  assert.ok(def);
  def.factory.repositories = [];
  const factoryId = store.repos.factories.defaultFactory().id;
  const { conversation } = store.repos.conversations.start(
    factoryId,
    "What shipped this week?",
  );
  const turn = (session: string | null = null) =>
    store.repos.runs.createConversationTurn({
      conversation_id: conversation.id,
      factory_id: factoryId,
      agent: "foreman",
      harness: "claude",
      model: null,
      input: "",
      session_id: session,
    });
  const argv = () => readFileSync(join(dir, "argv"), "utf8").split("\n");
  const stdin = () => readFileSync(join(dir, "stdin"), "utf8");
  const thread = () => store.repos.conversations.messages(conversation.id);
  const logged = () =>
    lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { dir, store, factory, factoryId, turn, argv, stdin, thread, logged };
}

const answered = [
  '{"type":"system","subtype":"init","session_id":"s-1","tools":[]}',
  '{"type":"result","subtype":"success","is_error":false,"duration_ms":900,"num_turns":2,"result":"Two pull requests merged.","session_id":"s-1","total_cost_usd":0.3}',
].join("\n");

test("a turn answers in the Conversation as its factory's Foreman, read-only and billed to the factory", async (t) => {
  const f = await fixture(t, answered);
  const run = f.turn();
  await f.factory.conversationTurn(run);

  const ended = f.store.repos.runs.conversationTurn(run.id);
  assert.equal(ended?.status, "succeeded");
  assert.equal(ended?.cost_usd, 0.3);
  assert.equal(ended?.session_id, "s-1");
  assert.ok(ended?.log_path);
  const reply = f.thread().at(-1);
  assert.equal(reply?.author, "foreman");
  assert.equal(reply?.factory_id, f.factoryId);
  assert.equal(reply?.run_id, run.id);
  assert.equal(reply?.body, "Two pull requests merged.");
  assert.match(f.stdin(), /Operator:\nWhat shipped this week\?/);

  // Read-only by reach: only the read tools, the conversation server, no cap.
  const argv = f.argv();
  const allowed = argv.slice(
    argv.indexOf("--allowedTools") + 1,
    argv.indexOf("--disallowedTools"),
  );
  assert.deepEqual(allowed, CONVERSATION_TOOLS);
  assert.ok(argv.includes("dontAsk"));
  assert.ok(!argv.includes("--max-budget-usd"));
  assert.ok(!argv.includes("--resume"));
  const config = argv[argv.indexOf("--mcp-config") + 1] ?? "";
  const servers = JSON.parse(readFileSync(config, "utf8")).mcpServers;
  assert.deepEqual(Object.keys(servers), ["nakara"]);
  assert.match(servers.nakara.args[0], /conversationMcp\.ts$/);

  const today = new Date().toISOString().slice(0, 10);
  assert.equal(f.store.repos.runs.spentSince(f.factoryId, today), 0.3);
});

test("the next turn resumes the Conversation's session and reads only what is new", async (t) => {
  const f = await fixture(t, answered);
  await f.factory.conversationTurn(f.turn());
  f.store.repos.conversations.addMessage(f.thread()[0]?.conversation_id ?? 0, {
    author: "operator",
    body: "Which one was bigger?",
  });
  await f.factory.conversationTurn(f.turn("s-1"));
  const argv = f.argv();
  assert.equal(argv[argv.indexOf("--resume") + 1], "s-1");
  assert.doesNotMatch(f.stdin(), /What shipped/);
  assert.match(f.stdin(), /Which one was bigger\?/);
});

test("a turn the harness fails says so in the Conversation", async (t) => {
  const f = await fixture(
    t,
    '{"type":"result","subtype":"error_during_execution","is_error":true,"duration_ms":5,"num_turns":0,"result":"boom","session_id":"s-2","total_cost_usd":0.01}',
  );
  const run = f.turn();
  await f.factory.conversationTurn(run);
  assert.equal(f.store.repos.runs.conversationTurn(run.id)?.status, "failed");
  const said = f.thread().at(-1);
  assert.equal(said?.author, "nakara");
  assert.match(said?.body ?? "", /^The Foreman could not answer/);
});

test("without a sandbox, and not allowed on the host, a turn never starts a harness", async (t) => {
  const f = await fixture(t, answered, { host: false });
  const run = f.turn();
  await f.factory.conversationTurn(run);
  const ended = f.store.repos.runs.conversationTurn(run.id);
  assert.equal(ended?.status, "failed");
  assert.match(ended?.error ?? "", /sandbox/);
  assert.throws(() => f.argv(), /ENOENT/);
  assert.match(f.thread().at(-1)?.body ?? "", /sandbox/);
});

test("Stop cancels a queued turn with a word in its Conversation, and refuses an ended one", async (t) => {
  const f = await fixture(t, answered);
  const queued = f.turn();
  const stopped = f.factory.stopRun(queued.id);
  assert.ok(stopped.ok);
  assert.equal(
    f.store.repos.runs.conversationTurn(queued.id)?.status,
    "cancelled",
  );
  assert.match(f.thread().at(-1)?.body ?? "", /^Stopped/);
  const again = f.factory.stopRun(queued.id);
  assert.equal(again.ok, false);
  assert.ok(!again.ok && again.code === "policy");
});

test("a write the Foreman tries is refused by the CLI, logged, and noted on its answer", async (t) => {
  const f = await fixture(
    t,
    [
      '{"type":"system","subtype":"init","session_id":"s-3","tools":[]}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"u1","name":"mcp__nakara__list_work_items","input":{}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"u2","name":"mcp__nakara__dispatch_agent","input":{"agent":"implement"}}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"u1","name":"mcp__nakara__list_work_items","input":{}}]}}',
      '{"type":"result","subtype":"success","is_error":false,"duration_ms":50,"num_turns":3,"result":"I cannot start work from here.","session_id":"s-3","total_cost_usd":0.05,"permission_denials":[{"tool_name":"mcp__nakara__dispatch_agent","tool_use_id":"u2","tool_input":{}}]}',
    ].join("\n"),
  );
  const run = f.turn();
  await f.factory.conversationTurn(run);
  const refusal = f
    .logged()
    .find((l) => l.event === "conversation.write_refused");
  assert.equal(refusal?.tool, "mcp__nakara__dispatch_agent");
  assert.equal(refusal?.run_id, run.id);
  const reply = f.thread().at(-1);
  assert.equal(reply?.author, "foreman");
  assert.deepEqual(JSON.parse(reply?.meta ?? "{}"), {
    tools: { mcp__nakara__list_work_items: 1, mcp__nakara__dispatch_agent: 1 },
    costUsd: 0.05,
    refused: ["mcp__nakara__dispatch_agent"],
  });
  assert.deepEqual(
    JSON.parse(f.store.repos.runs.conversationTurn(run.id)?.tools ?? "{}"),
    { mcp__nakara__list_work_items: 1, mcp__nakara__dispatch_agent: 1 },
  );
});

test("posting in a Conversation runs one Foreman Turn through the scheduler and stores its answer", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-e2e-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.NAKARA_ALLOW_HOST_FOREMAN = "1";
  t.after(() => delete process.env.NAKARA_ALLOW_HOST_FOREMAN);
  const out = join(dir, "out.jsonl");
  writeFileSync(out, answered);
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh\necho x >> '${dir}/calls'\nprintf '%s\\n' "$@" > '${dir}/argv'\ncat > /dev/null\ncat '${out}'\n`,
    { mode: 0o755 },
  );
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const registry = new FactoryRegistry(
    store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: fake,
    }),
  );
  t.after(() => registry.drain(1000));
  assert.ok((await registry.default.reloadDefinition()).ok);
  const def = registry.default.definition;
  assert.ok(def);
  def.factory.repositories = [];
  const factoryId = store.repos.factories.defaultFactory().id;

  const { conversation } = registry.conversations.start(
    factoryId,
    "What shipped?",
  );
  const answers = () =>
    store.repos.conversations
      .messages(conversation.id)
      .filter((m) => m.author === "foreman");
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++)
      await new Promise((r) => setTimeout(r, 25));
    assert.ok(done());
  };
  await until(() => answers().length === 1);
  assert.equal(answers()[0]?.body, "Two pull requests merged.");
  assert.equal(readFileSync(join(dir, "calls"), "utf8"), "x\n");

  registry.conversations.reply(conversation.id, "Which was bigger?");
  await until(() => answers().length === 2);
  const argv = readFileSync(join(dir, "argv"), "utf8").split("\n");
  assert.equal(argv[argv.indexOf("--resume") + 1], "s-1");
});
