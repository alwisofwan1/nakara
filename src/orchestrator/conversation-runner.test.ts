import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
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
  AUTO_TITLE_LENGTH,
  CONVERSATION_TOOLS,
  cleanTitle,
  conversationPrompt,
  TITLE_SYSTEM_PROMPT,
  TRANSCRIPT_MESSAGES,
} from "./conversation-runner.ts";
import { dailySpend } from "./daily-budget.ts";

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

/** A title run's transcript: the model's title, at a cost. */
const titled = (title: string, cost = 0.01) =>
  [
    '{"type":"system","subtype":"init","session_id":"t-1","tools":[]}',
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 300,
      num_turns: 1,
      result: title,
      session_id: "t-1",
      total_cost_usd: cost,
    }),
  ].join("\n");

/**
 * A factory whose foreman is a fake claude: it records its argv and prompt,
 * then prints `transcript`. A title run records apart and prints `title`.
 */
async function fixture(
  t: TestContext,
  transcript: string,
  {
    host = true,
    hang = false,
    afterStop,
    offer,
    title = titled("Weekly shipping report"),
    titleExit = 0,
    titleGate = false,
  }: {
    host?: boolean;
    hang?: boolean;
    /** Left where the turn's MCP server would leave an offer_work_item call. */
    offer?: unknown;
    /** Printed half a second after `transcript`, as a CLI that finishes anyway. */
    afterStop?: string;
    /** What a title run prints. */
    title?: string;
    /** How a title run exits. */
    titleExit?: number;
    /** A title run waits for the file `title-gate` before it prints. */
    titleGate?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-"));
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
  // A title run has no MCP config: it records apart and prints `title`.
  writeFileSync(join(dir, "title.jsonl"), title);
  const gate = titleGate
    ? `while [ ! -f '${dir}/title-gate' ]; do sleep 0.05; done\n`
    : "";
  const titleRun = `case " $* " in *" --mcp-config "*) ;; *)\nprintf '%s\\n' "$@" > '${dir}/title-argv'\ncat > '${dir}/title-stdin'\n${gate}cat '${dir}/title.jsonl'\nexit ${titleExit};;\nesac\n`;
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh\n${titleRun}printf '%s\\n' "$@" > '${dir}/argv'\ncat > '${dir}/stdin'\n${leaveOffer}cat '${out}'\n${afterStop !== undefined ? `trap '' TERM\necho\nsleep 0.5\ncat '${dir}/after-stop.jsonl'\n` : ""}${hang ? "exec sleep 30\n" : ""}`,
    { mode: 0o755 },
  );
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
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
  // A title run may still be going when the test ends.
  t.after(async () => {
    writeFileSync(join(dir, "title-gate"), "");
    await factory.conversationTitles();
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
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
  const titleArgv = () =>
    readFileSync(join(dir, "title-argv"), "utf8").split("\n");
  const titleStdin = () => readFileSync(join(dir, "title-stdin"), "utf8");
  const thread = () => store.repos.conversations.messages(conversation.id);
  const logged = () =>
    lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return {
    dir,
    store,
    factory,
    factoryId,
    conversation,
    turn,
    argv,
    stdin,
    titleArgv,
    titleStdin,
    thread,
    logged,
  };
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
  // A stopped answer is no answer to title the Conversation by (#183).
  await f.factory.conversationTitles();
  assert.equal(f.store.repos.runs.titleRuns(run.conversation_id).length, 0);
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
    // A title run (no MCP config) is not a call of the turn's.
    `#!/bin/sh\ncase " $* " in *" --mcp-config "*) ;; *) cat > /dev/null; exit 1;; esac\necho x >> '${dir}/calls'\nprintf '%s\\n' "$@" > '${dir}/argv'\ncat > /dev/null\ncat '${out}'\n`,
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
  // Call n answers "answer n" in session s-n, costing $0.n, and keeps its
  // prompt. A title run (no MCP config) is not counted and costs nothing.
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh
case " $* " in *" --mcp-config "*) ;; *)
cat > /dev/null
echo '{"type":"result","subtype":"success","is_error":false,"duration_ms":9,"num_turns":1,"result":"Blocked work","session_id":"t","total_cost_usd":0}'
exit 0;;
esac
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
  // Titled once, by a run billed to the first Foreman that answered (#183).
  await Promise.all(registry.factories.map((f) => f.conversationTitles()));
  assert.deepEqual(
    store.repos.runs
      .titleRuns(conversation.id)
      .map((r) => [r.factory_id, r.status]),
    [[docs.id, "succeeded"]],
  );
  assert.equal(
    store.repos.conversations.conversation(conversation.id)?.title,
    "Blocked work",
  );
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

test("cleanTitle keeps the first line, without quotes, Markdown, a prefix or a final period, at most 60 characters", () => {
  assert.equal(cleanTitle('"Shipped this week."'), "Shipped this week");
  assert.equal(cleanTitle("**Shipped** this `week`"), "Shipped this week");
  assert.equal(cleanTitle("# Title: Rilis minggu ini"), "Rilis minggu ini");
  assert.equal(cleanTitle("“Rilis minggu ini.”"), "Rilis minggu ini");
  assert.equal(
    cleanTitle("\n\n  Retry imports  \nSecond line"),
    "Retry imports",
  );
  assert.equal(cleanTitle("- snake_case names"), "snake_case names");
  // An ellipsis the model wrote is not a final period.
  assert.equal(cleanTitle("Waiting on…"), "Waiting on…");
  const long = `${"a".repeat(30)} ${"b".repeat(40)}`;
  const cut = cleanTitle(long);
  assert.equal([...(cut ?? "")].length, AUTO_TITLE_LENGTH);
  assert.ok(cut?.endsWith("…"));
  assert.equal(cleanTitle("x".repeat(60)), "x".repeat(60));
  // Cut by characters, not UTF-16 units.
  assert.equal([...(cleanTitle("😀".repeat(70)) ?? "")].length, 60);
  assert.equal(cleanTitle(""), null);
  assert.equal(cleanTitle('  ""  \n'), null);
  assert.equal(cleanTitle("**."), null);
});

test("titles a Conversation after its first answer, with the conversation model and no tools", async (t) => {
  const f = await fixture(t, answered, {
    title: titled('"Shipped this week."'),
  });
  const changes: string[] = [];
  f.store.changes.on("change", (e) => changes.push(`${e.type}:${e.id}`));
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();

  const titled_ = f.store.repos.conversations.conversation(f.conversation.id);
  assert.equal(titled_?.title, "Shipped this week");
  assert.equal(titled_?.title_source, "auto");
  // The feed and the thread header hear of it.
  assert.ok(changes.includes(`conversation:${f.conversation.id}`));
  assert.ok(changes.includes("conversations:global"));
  // The thread says nothing about it.
  assert.deepEqual(
    f.thread().map((m) => m.author),
    ["operator", "foreman"],
  );
  const def = f.factory.definition;
  assert.ok(def?.foreman.conversation);
  const argv = f.titleArgv();
  assert.equal(
    argv[argv.indexOf("--model") + 1],
    def.foreman.conversation.model,
  );
  assert.equal(
    argv[argv.indexOf("--effort") + 1],
    def.foreman.conversation.effort,
  );
  assert.ok(argv.includes("dontAsk"));
  assert.ok(!argv.includes("--allowedTools"));
  assert.ok(!argv.includes("--mcp-config"));
  assert.ok(!argv.includes("--resume"));
  assert.ok(argv.includes("Bash(gh pr merge:*)"));
  const system = argv[argv.indexOf("--append-system-prompt-file") + 1] ?? "";
  assert.equal(readFileSync(system, "utf8"), TITLE_SYSTEM_PROMPT);
  const prompt = f.titleStdin();
  assert.match(prompt, /What shipped this week\?/);
  assert.match(prompt, /Two pull requests merged\./);
});

test("does not title twice: a later answer starts no title run", async (t) => {
  const f = await fixture(t, answered);
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  f.store.repos.conversations.addMessage(f.conversation.id, {
    author: "operator",
    body: "Which one was bigger?",
  });
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 1);
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title,
    "Weekly shipping report",
  );
});

test("keeps the first line when the title run fails, gives an empty title, or the Daily Budget holds", async (t) => {
  for (const [name, options] of [
    ["exits non-zero", { title: "", titleExit: 1 }],
    ["empty", { title: titled('  "" ') }],
  ] as const) {
    const f = await fixture(t, answered, options);
    await f.factory.conversationTurn(f.turn());
    await f.factory.conversationTitles();
    const kept = f.store.repos.conversations.conversation(f.conversation.id);
    assert.equal(kept?.title, "What shipped this week?", name);
    assert.equal(kept?.title_source, "message", name);
    assert.deepEqual(
      f.thread().map((m) => m.author),
      ["operator", "foreman"],
      name,
    );
    const failed = f
      .logged()
      .find((l) => l.event === "conversation.title_failed");
    assert.equal(failed?.level, "warn", name);
    assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 1);
  }
  // The answer takes the factory over its Daily Budget: no title run starts.
  const f = await fixture(t, answered);
  f.store.repos.factorySettings.saveLimits(f.factoryId, {
    dailyBudgetUsd: 0.2,
  });
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 0);
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title_source,
    "message",
  );
  assert.equal(
    f.logged().find((l) => l.event === "conversation.title_failed")?.reason,
    "daily budget",
  );
});

test("a rename wins over a late title, and a rename before the first answer stops the title run", async (t) => {
  const f = await fixture(t, answered, { titleGate: true });
  await f.factory.conversationTurn(f.turn());
  // The title run is going: rename now, then let it finish.
  for (let i = 0; i < 200 && !existsSync(join(f.dir, "title-argv")); i++)
    await new Promise((r) => setTimeout(r, 25));
  assert.ok(existsSync(join(f.dir, "title-argv")));
  f.store.repos.conversations.setTitle(f.conversation.id, "Mine", "operator");
  writeFileSync(join(f.dir, "title-gate"), "");
  await f.factory.conversationTitles();
  const renamed = f.store.repos.conversations.conversation(f.conversation.id);
  assert.equal(renamed?.title, "Mine");
  assert.equal(renamed?.title_source, "operator");
  assert.equal(
    f.store.repos.runs.titleRuns(f.conversation.id)[0]?.status,
    "succeeded",
  );

  const early = await fixture(t, answered);
  early.store.repos.conversations.setTitle(
    early.conversation.id,
    "Early",
    "operator",
  );
  await early.factory.conversationTurn(early.turn());
  await early.factory.conversationTitles();
  assert.equal(
    early.store.repos.runs.titleRuns(early.conversation.id).length,
    0,
  );
  assert.equal(
    early.store.repos.conversations.conversation(early.conversation.id)?.title,
    "Early",
  );
});

test("no title for a given title: a Conversation Nakara started keeps its title", async (t) => {
  const f = await fixture(t, answered);
  const conversation = f.factory.startConversation(
    "Dependency audit · Mon 14 Dec",
    "Dependency audit fired.",
  );
  assert.equal(conversation.title_source, "given");
  const [queued] = f.store.repos.runs.conversationTurns(conversation.id);
  assert.ok(queued);
  await f.factory.conversationTurn(queued);
  await f.factory.conversationTitles();
  assert.equal(f.store.repos.runs.titleRuns(conversation.id).length, 0);
  assert.equal(
    f.store.repos.conversations.conversation(conversation.id)?.title,
    "Dependency audit · Mon 14 Dec",
  );
});

test("the title run is billed to the factory and hidden from the Conversation's turns", async (t) => {
  const f = await fixture(t, answered, { title: titled("Shipped", 0.05) });
  const run = f.turn();
  await f.factory.conversationTurn(run);
  await f.factory.conversationTitles();
  const [title] = f.store.repos.runs.titleRuns(f.conversation.id);
  assert.equal(title?.role, "title");
  assert.equal(title?.factory_id, f.factoryId);
  assert.equal(title?.cost_usd, 0.05);
  assert.ok(
    Math.abs(dailySpend(f.store, f.factoryId, new Date()).spentUsd - 0.35) <
      1e-9,
  );
  assert.deepEqual(
    f.store.repos.runs.conversationTurns(f.conversation.id).map((r) => r.id),
    [run.id],
  );
  assert.equal(f.store.repos.runs.conversationTurn(title?.id ?? 0), undefined);
  // The next turn resumes the answer's session, never the title run's.
  assert.equal(
    f.store.repos.runs.latestConversationSession(
      f.conversation.id,
      f.factoryId,
    ),
    "s-1",
  );
  // The Runs page still lists it.
  assert.ok(f.store.recentRuns({}).some((r) => r.id === title?.id));
});

test("an answer stopped before it finished does not count: the first full answer titles the Conversation", async (t) => {
  const f = await fixture(t, answered);
  const stopped = f.turn();
  f.store.repos.conversations.addMessage(f.conversation.id, {
    author: "foreman",
    factoryId: f.factoryId,
    runId: stopped.id,
    body: "Two pull",
    meta: { tools: {}, costUsd: 0, stopped: true },
  });
  f.store.repos.runs.finishRun(stopped.id, {
    status: "cancelled",
    result: null,
    error: null,
    cost_usd: 0,
    num_turns: null,
    duration_ms: null,
    session_id: null,
    log_path: null,
  });
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 1);
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title,
    "Weekly shipping report",
  );
});
