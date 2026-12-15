import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { loadConfig } from "../config.ts";
import { type ConversationMessage, Store, stubFactorySeed } from "../db.ts";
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

test("/work asks the Foreman to draft one Work Item from the whole thread, with an offer, Spec for large scope (#180)", () => {
  const messages = [
    message(1, "operator", "Imports fail at night."),
    message(2, "foreman", "Retry, or alert?", 1),
    message(3, "operator", "Retry twice, then alert #ops."),
    message(4, "operator", "/work keep it to the importer"),
  ];
  const prompt = conversationPrompt(messages, slugs, 1, false);
  assert.match(prompt, /Retry twice, then alert #ops\./);
  assert.doesNotMatch(prompt, /Answer the Operator's last message\.$/);
  assert.match(prompt, /whole thread/);
  assert.match(prompt, /offer_work_item/);
  assert.match(prompt, /`spec: true`/);
  // The note after /work is the Operator's word on the draft.
  assert.match(prompt, /keep it to the importer/);
  // Only the last message is a command: an older /work is just text.
  const later = [...messages, message(5, "operator", "And stuck?")];
  assert.match(
    conversationPrompt(later, slugs, 1, false),
    /Answer the Operator's last message\.$/,
  );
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
  {
    host = true,
    hang = false,
    afterStop,
    offer,
  }: {
    host?: boolean;
    hang?: boolean;
    /** Left where the turn's MCP server would leave an offer_work_item call. */
    offer?: unknown;
    /** Printed half a second after `transcript`, as a CLI that finishes anyway. */
    afterStop?: string;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (host) {
    process.env.NAKARA_ALLOW_HOST_FOREMAN = "1";
    t.after(() => delete process.env.NAKARA_ALLOW_HOST_FOREMAN);
  }
  const out = join(dir, "out.jsonl");
  writeFileSync(out, transcript);
  if (afterStop !== undefined)
    writeFileSync(join(dir, "after-stop.jsonl"), afterStop);
  if (offer !== undefined)
    writeFileSync(join(dir, "offer.json"), JSON.stringify(offer));
  // The offer's path, from the MCP config the runner wrote for the turn.
  const leaveOffer =
    offer === undefined
      ? ""
      : `cfg=$(awk 'p{print;exit} /^--mcp-config$/{p=1}' '${dir}/argv')\ncp '${dir}/offer.json' "$(sed -n 's/.*"NAKARA_OFFER": "\\([^"]*\\)".*/\\1/p' "$cfg")"\n`;
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/argv'\ncat > '${dir}/stdin'\n${leaveOffer}cat '${out}'\n${afterStop !== undefined ? `trap '' TERM\necho\nsleep 0.5\ncat '${dir}/after-stop.jsonl'\n` : ""}${hang ? "exec sleep 30\n" : ""}`,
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

const delta = (text: string) =>
  JSON.stringify({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
    session_id: "s-1",
  });
const streamed = [
  '{"type":"system","subtype":"init","session_id":"s-1","tools":[]}',
  JSON.stringify({
    type: "stream_event",
    event: {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "tu-1", name: "Read", input: {} },
    },
    session_id: "s-1",
  }),
  '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu-1","name":"Read","input":{}}]},"session_id":"s-1"}',
  delta("Two pull "),
  delta("requests "),
  delta("merged."),
  '{"type":"result","subtype":"success","is_error":false,"duration_ms":900,"num_turns":2,"result":"Two pull requests merged.","session_id":"s-1","total_cost_usd":0.3}',
].join("\n");

test("a turn streams its answer as it is written, tools as they start, and stores the answer once", async (t) => {
  const f = await fixture(t, streamed);
  const run = f.turn();
  const seen: { text: string; tools: string[] }[] = [];
  let ended = 0;
  f.factory.conversationLive.on("delta", (event) => {
    assert.equal(event.turnId, run.id);
    assert.equal(event.conversationId, run.conversation_id);
    seen.push({ text: event.text, tools: event.tools });
  });
  f.factory.conversationLive.on("end", () => ended++);
  await f.factory.conversationTurn(run);

  assert.ok(f.argv().includes("--include-partial-messages"));
  // The text only grows, ends as the answer, and the tool shows once, from its start.
  assert.ok(seen.length > 0);
  for (const [i, event] of seen.entries())
    assert.ok(event.text.startsWith(seen[i - 1]?.text ?? ""));
  assert.equal(seen.at(-1)?.text, "Two pull requests merged.");
  assert.deepEqual(seen.at(-1)?.tools, ["Read"]);
  assert.equal(ended, 1);
  // Nothing is left streaming once the answer is stored.
  assert.equal(
    f.factory.conversationLive.streaming(run.conversation_id),
    undefined,
  );
  const answers = f.thread().filter((m) => m.author === "foreman");
  assert.equal(answers.length, 1);
  assert.equal(answers[0]?.body, "Two pull requests merged.");
  assert.deepEqual(JSON.parse(answers[0]?.meta ?? "{}").tools, { Read: 1 });
  // How long the first words took is in the log.
  const first = f.logged().find((l) => l.event === "conversation.first_token");
  assert.equal(typeof first?.ms, "number");
});

test("Stop while an answer streams keeps what was written, marked stopped, and bills it", async (t) => {
  const f = await fixture(
    t,
    [
      '{"type":"system","subtype":"init","session_id":"s-1","tools":[]}',
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "message_start",
          message: {
            id: "msg_1",
            model: "claude-opus-5-5",
            usage: { input_tokens: 1000, output_tokens: 1 },
          },
        },
      }),
      delta("Two pull "),
      delta("requests"),
      JSON.stringify({
        type: "stream_event",
        event: { type: "message_delta", usage: { output_tokens: 2000 } },
      }),
    ].join("\n"),
    { hang: true },
  );
  const run = f.turn();
  const writing = new Promise<void>((resolve) =>
    f.factory.conversationLive.on("delta", (event) => {
      if (event.text === "Two pull requests") resolve();
    }),
  );
  const turn = f.factory.conversationTurn(run);
  await writing;
  const stopAt = Date.now();
  assert.deepEqual(f.factory.stopRun(run.id), {
    ok: true,
    run: f.store.repos.runs.conversationTurn(run.id),
  });
  await turn;
  assert.ok(Date.now() - stopAt < 2_000, "the turn ends within 2 s");

  const ended = f.store.repos.runs.conversationTurn(run.id);
  assert.equal(ended?.status, "cancelled");
  // 1000 input and 2000 output tokens at $4/$20 per million.
  assert.ok(
    Math.abs((ended?.cost_usd ?? 0) - 0.044) < 1e-9,
    String(ended?.cost_usd),
  );
  const kept = f.thread().at(-1);
  assert.equal(kept?.author, "foreman");
  assert.equal(kept?.run_id, run.id);
  assert.equal(kept?.body, "Two pull requests");
  assert.deepEqual(JSON.parse(kept?.meta ?? "{}"), {
    tools: {},
    costUsd: ended?.cost_usd,
    stopped: true,
  });
  assert.equal(
    f.factory.conversationLive.streaming(run.conversation_id),
    undefined,
  );
});

test("a second message's turn resumes the session the first one left, unasked", async (t) => {
  const f = await fixture(t, answered);
  await f.factory.conversationTurn(f.turn());
  // Turns are queued with no session (ConversationService); the runner finds it.
  await f.factory.conversationTurn(f.turn());
  const argv = f.argv();
  assert.equal(argv[argv.indexOf("--resume") + 1], "s-1");
});

test("Stop wins over a CLI that finishes anyway: the text up to the Stop is kept, billed at the CLI's total", async (t) => {
  // The real CLI may complete the answer and report success after SIGTERM.
  const f = await fixture(
    t,
    [
      '{"type":"system","subtype":"init","session_id":"s-1","tools":[]}',
      delta("Two pull "),
      delta("requests"),
    ].join("\n"),
    {
      afterStop: [
        delta(" merged, and one more."),
        '{"type":"result","subtype":"success","is_error":false,"duration_ms":900,"num_turns":1,"result":"Two pull requests merged, and one more.","session_id":"s-1","total_cost_usd":0.3}',
      ].join("\n"),
    },
  );
  const run = f.turn();
  const writing = new Promise<void>((resolve) =>
    f.factory.conversationLive.on("delta", (event) => {
      if (event.text === "Two pull requests") resolve();
    }),
  );
  const turn = f.factory.conversationTurn(run);
  await writing;
  assert.equal(f.factory.stopRun(run.id).ok, true);
  await turn;

  const ended = f.store.repos.runs.conversationTurn(run.id);
  assert.equal(ended?.status, "cancelled");
  assert.equal(ended?.cost_usd, 0.3);
  const kept = f.thread().at(-1);
  assert.equal(kept?.author, "foreman");
  assert.equal(kept?.body, "Two pull requests");
  assert.equal(JSON.parse(kept?.meta ?? "{}").stopped, true);
});

test("an offer the Foreman makes in a turn goes on its answer, and the snapshot names the repositories", async (t) => {
  const offer = {
    title: "Retry failed imports",
    repository: null,
    summary: "Imports that fail are dropped; retry them twice.",
  };
  const f = await fixture(t, answered, { offer });
  await f.factory.conversationTurn(f.turn());
  const reply = f.thread().at(-1);
  assert.equal(reply?.author, "foreman");
  assert.deepEqual(JSON.parse(reply?.meta ?? "{}").offer, offer);
  // The next turn starts with no offer of its own.
  await f.factory.conversationTurn(f.turn());
  const argv = f.argv();
  const config = JSON.parse(
    readFileSync(argv[argv.indexOf("--mcp-config") + 1] ?? "", "utf8"),
  );
  assert.match(config.mcpServers.nakara.env.NAKARA_OFFER, /offer\.json$/);
  const state = JSON.parse(
    readFileSync(config.mcpServers.nakara.env.NAKARA_STATE, "utf8"),
  );
  assert.deepEqual(state.repositories, []);
});

test("a turn's snapshot holds the open pull requests the GitHub poll last read, each with its Work Item, without asking GitHub (#178)", async (t) => {
  const f = await fixture(t, answered);
  const def = f.factory.definition;
  assert.ok(def);
  // Deferred: no checkout, which would clone from GitHub.
  def.factory.repositories = [
    { owner: "acme", name: "widgets", deferred: true },
    { owner: "acme", name: "ledger", deferred: true },
  ] as typeof def.factory.repositories;
  const item = f.store.createItem({
    title: "Login redirect",
    request: "Fix it",
    source: "manual",
  });
  f.store.updateItem(item.id, {
    pr_url: "https://github.com/acme/widgets/pull/12",
  });
  const pr = {
    repo: "acme/widgets",
    number: 12,
    title: "Fix the login redirect",
    url: "https://github.com/acme/widgets/pull/12",
    author: "nakara-bot",
    draft: false,
    checks: "passing",
    reviewDecision: "REVIEW_REQUIRED",
    reviewRequested: ["operator"],
    updatedAt: "2026-12-14T08:00:00Z",
  };
  f.store.setKv(
    "github:openPrs:acme/widgets",
    JSON.stringify({
      at: "2026-12-14T09:20:00Z",
      pullRequests: [pr],
      error: null,
    }),
  );
  f.store.setKv(
    "github:openPrs:acme/ledger",
    JSON.stringify({
      at: "2026-12-14T09:00:00Z",
      pullRequests: [],
      error: "HTTP 404: Not Found",
    }),
  );
  f.store.setKv(
    "github:lastPoll",
    JSON.stringify({ at: "2026-12-14T09:20:23Z", error: null }),
  );
  await f.factory.conversationTurn(f.turn());
  const argv = f.argv();
  const config = JSON.parse(
    readFileSync(argv[argv.indexOf("--mcp-config") + 1] ?? "", "utf8"),
  );
  const { github } = JSON.parse(
    readFileSync(config.mcpServers.nakara.env.NAKARA_STATE, "utf8"),
  );
  assert.deepEqual(github, {
    // The oldest read of the factory's repositories.
    readAt: "2026-12-14T09:00:00Z",
    pullRequests: [
      { ...pr, workItem: { id: item.id, title: "Login redirect" } },
    ],
    unreadable: [{ repo: "acme/ledger", error: "HTTP 404: Not Found" }],
    truncated: [],
    lastPoll: { at: "2026-12-14T09:20:23Z", error: null },
  });
});

test("an offer may ask for a Spec; the answer keeps it (#180)", async (t) => {
  const offer = {
    title: "Rework the importer",
    repository: null,
    summary: "Retry twice, then alert.",
    spec: true,
  };
  const f = await fixture(t, answered, { offer });
  await f.factory.conversationTurn(f.turn());
  assert.deepEqual(JSON.parse(f.thread().at(-1)?.meta ?? "{}").offer, offer);
});

test("an answer without an offer carries none", async (t) => {
  const f = await fixture(t, answered);
  await f.factory.conversationTurn(f.turn());
  assert.equal(JSON.parse(f.thread().at(-1)?.meta ?? "{}").offer, undefined);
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

test("Foremen mentioned at Home answer in turn, in mention order, each in its own session and billed to its own factory", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-home-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.NAKARA_ALLOW_HOST_FOREMAN = "1";
  t.after(() => delete process.env.NAKARA_ALLOW_HOST_FOREMAN);
  // Call n answers "answer n" in session s-n, costing $0.n, and keeps its prompt.
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh
echo x >> '${dir}/calls'
n=$(wc -l < '${dir}/calls' | tr -d ' ')
printf '%s\\n' "$@" > "${dir}/argv-$n"
cat > "${dir}/stdin-$n"
sleep 0.2
echo '{"type":"system","subtype":"init","session_id":"s-'$n'","tools":[]}'
echo '{"type":"result","subtype":"success","is_error":false,"duration_ms":9,"num_turns":1,"result":"answer '$n'","session_id":"s-'$n'","total_cost_usd":0.'$n'}'
`,
    { mode: 0o755 },
  );
  cpSync("factory", join(dir, "docs-factory"), { recursive: true });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const docs = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "docs",
    name: "Docs",
    definition_dir: join(dir, "docs-factory"),
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: fake,
    }),
  );
  t.after(() => registry.drain(1000));
  for (const factory of registry.factories) {
    assert.ok((await factory.reloadDefinition()).ok);
    const def = factory.definition;
    assert.ok(def);
    def.factory.repositories = [];
  }
  const main = store.repos.factories.defaultFactory().id;
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 400 && !done(); i++)
      await new Promise((r) => setTimeout(r, 25));
    assert.ok(done());
  };

  const { conversation } = registry.conversations.start(
    null,
    "@docs @default what is blocked?",
    [docs.id, main],
  );
  const answers = () =>
    store.repos.conversations
      .messages(conversation.id)
      .filter((m) => m.author === "foreman");
  await until(() => answers().length === 2);
  // In mention order, one after the other: the second read the first's answer.
  assert.deepEqual(
    answers().map((m) => [m.factory_id, m.body]),
    [
      [docs.id, "answer 1"],
      [main, "answer 2"],
    ],
  );
  assert.match(readFileSync(join(dir, "stdin-2"), "utf8"), /answer 1/);
  // Each turn is billed to its own factory.
  const since = "2000-01-01T00:00:00.000Z";
  assert.equal(store.repos.runs.spentSince(docs.id, since), 0.1);
  assert.equal(store.repos.runs.spentSince(main, since), 0.2);

  // A follow-up to both: each resumes the session its own factory left.
  registry.conversations.reply(conversation.id, "And why?");
  await until(() => answers().length === 4);
  const resumed = [3, 4].map((n) => {
    const argv = readFileSync(join(dir, `argv-${n}`), "utf8").split("\n");
    return argv[argv.indexOf("--resume") + 1];
  });
  assert.deepEqual(resumed, ["s-1", "s-2"]);
});

test("in a Conversation an Automation started, the Foreman reads what fired and its instructions, posts first read-only, and may offer a Work Item (#151)", async (t) => {
  const offer = {
    title: "Bump lodash to 4.17.21",
    repository: null,
    summary: "npm audit: one high advisory, fixed by a patch bump.",
  };
  const f = await fixture(t, answered, { offer });
  const conversation = f.factory.startConversation(
    "Dependency audit · Mon 14 Dec",
    "Dependency audit fired. Its schedule fired.\n\nThe Automation's instructions:\n\nAudit the dependencies.",
  );
  const [queued] = f.store.repos.runs.conversationTurns(conversation.id);
  assert.ok(queued);
  await f.factory.conversationTurn(queued);

  const stdin = f.stdin();
  assert.match(stdin, /^Nakara:\nDependency audit fired\./);
  assert.match(stdin, /Audit the dependencies\./);
  assert.doesNotMatch(stdin, /Answer the Operator's last message/);
  assert.match(
    stdin,
    /An Automation started this Conversation\. Post first: do what its instructions ask, read-only, and say what you found\. If work is needed, offer it with offer_work_item\.$/,
  );
  // Read-only, as every Conversation Turn.
  const argv = f.argv();
  assert.deepEqual(
    argv.slice(
      argv.indexOf("--allowedTools") + 1,
      argv.indexOf("--disallowedTools"),
    ),
    CONVERSATION_TOOLS,
  );
  const thread = f.store.repos.conversations.messages(conversation.id);
  assert.deepEqual(
    thread.map((m) => m.author),
    ["nakara", "foreman"],
  );
  assert.deepEqual(JSON.parse(thread[1]?.meta ?? "{}").offer, offer);
});

test("a Conversation Turn answers with the Foreman's chat model and effort, logs how long each stage took, and reuses a fresh checkout without fetching (#168)", async (t) => {
  const f = await fixture(t, answered);
  // GitHub, offline: a local origin and the repository cache's bare clone of it.
  const origin = join(f.dir, "origin");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  writeFileSync(join(origin, "README.md"), "hi\n");
  git(origin, "add", ".");
  git(
    origin,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-qm",
    "init",
  );
  const cache = join(f.dir, "repos", "acme");
  mkdirSync(cache, { recursive: true });
  git(cache, "clone", "-q", "--bare", origin, "widgets.git");
  git(
    join(cache, "widgets.git"),
    "config",
    "remote.origin.fetch",
    "+refs/heads/*:refs/remotes/origin/*",
  );
  const def = f.factory.definition;
  assert.ok(def);
  def.factory.repositories = [{ owner: "acme", name: "widgets" }];

  await f.factory.conversationTurn(f.turn());
  // The bundled Foreman chats with sonnet at medium effort; Work Items keep opus, high.
  const argv = f.argv();
  assert.equal(argv[argv.indexOf("--model") + 1], "sonnet");
  assert.equal(argv[argv.indexOf("--effort") + 1], "medium");
  assert.equal(def.foreman.harness.model, "opus");

  await f.factory.conversationTurn(f.turn("s-1"));
  const timings = f.logged().filter((l) => l.event === "conversation.timing");
  assert.equal(timings.length, 2);
  for (const timing of timings)
    for (const stage of ["queue_ms", "checkout_ms", "sandbox_ms", "total_ms"])
      assert.equal(typeof timing[stage], "number", stage);
  // This fake answers without streaming text: no first token to time.
  assert.deepEqual(
    timings.map((t) => t.first_token_ms),
    [null, null],
  );
  // The first turn fetched from GitHub; the next, minutes inside the window, did not.
  assert.deepEqual(
    timings.map((t) => t.fetched),
    [true, false],
  );
});
