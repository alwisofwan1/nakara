import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { readLearnings } from "../definition/write.ts";
import { loadConfig } from "../config.ts";
import { type ConversationMessage, Store, stubFactorySeed } from "../db.ts";
import { GithubPoller } from "../intake/github.ts";
import { Logger } from "../telemetry/log.ts";
import { createApp } from "../web/test-support.ts";
import { Metrics } from "../telemetry/metrics.ts";
import { Factory } from "./factory.ts";
import { FactoryRegistry } from "./registry.ts";
import {
  AUTO_TITLE_LENGTH,
  attachmentsContract,
  CONVERSATION_TOOLS,
  conversationSystemPrompt,
  cleanTitle,
  conversationPrompt,
  TITLE_SYSTEM_PROMPT,
  TRANSCRIPT_MESSAGES,
} from "./conversation-runner.ts";
import { deleteConversation } from "./conversation-delete.ts";
import { dailySpend } from "./daily-budget.ts";
import { fileName, filesDir, sha256 } from "../runner/attachments.ts";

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
 * A fake `docker` on PATH: egress setup sees a v26+ server, a running proxy
 * and a reachable network; a run's own `docker run` is recorded in `dir`
 * (docker-argv-turn, docker-argv-title), then runs `fake` on the host with
 * the environment the container would get.
 */
function fakeDocker(t: TestContext, dir: string, fake: string) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "docker"),
    `#!${process.execPath}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const a = process.argv.slice(2);
if (a[0] === "version") { console.log("27.0.0"); process.exit(0); }
if (a[0] === "inspect") { console.log("true"); process.exit(0); }
if (a[0] !== "run") process.exit(0);
const image = a.indexOf("nakara-agent");
// The claude after the image: a turn's comes behind its gh guard's shell.
const claude = image < 0 ? -1 : a.indexOf("claude", image);
if (claude < 0) process.exit(0);
const inner = a.slice(claude + 1);
const kind = inner.includes("--mcp-config") ? "turn" : "title";
fs.writeFileSync(${JSON.stringify(dir)} + "/docker-argv-" + kind, a.join("\\n"));
const names = a.flatMap((x, i) => (x === "-e" ? [a[i + 1]] : []));
const env = Object.fromEntries(names.map((n) => [n, process.env[n] ?? ""]));
env.PATH = process.env.PATH;
const r = spawnSync(${JSON.stringify(fake)}, inner, { env, stdio: "inherit" });
process.exit(r.status ?? 1);
`,
    { mode: 0o755 },
  );
  const saved = {
    PATH: process.env.PATH,
    NAKARA_AGENT_GH_TOKEN: process.env.NAKARA_AGENT_GH_TOKEN,
    CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN,
  };
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.NAKARA_AGENT_GH_TOKEN = "ghp_agent";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth-model";
  t.after(() => {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
}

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
    actions,
    title = titled("Weekly shipping report"),
    titleExit = 0,
    titleGate = false,
    titleIgnoresTerm = false,
    docker = false,
    config = {},
  }: {
    host?: boolean;
    hang?: boolean;
    /** Left where the turn's MCP server would leave an offer_work_item call. */
    offer?: unknown;
    /** Likewise for offer_actions, made once the Conversation exists. */
    actions?: (store: Store) => unknown;
    /** Printed half a second after `transcript`, as a CLI that finishes anyway. */
    afterStop?: string;
    /** What a title run prints. */
    title?: string;
    /** How a title run exits. */
    titleExit?: number;
    /** A title run waits for the file `title-gate` before it prints. */
    titleGate?: boolean;
    /** A title run ignores SIGTERM, as a CLI that finishes its answer anyway. */
    titleIgnoresTerm?: boolean;
    /**
     * Runs go through a fake `docker` on PATH that records its arguments
     * (docker-argv-turn, docker-argv-title) and runs the fake claude.
     */
    docker?: boolean;
    /** More settings for the factory's config. */
    config?: Record<string, string>;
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
  const leaveActions = actions
    ? `cfg=$(awk 'p{print;exit} /^--mcp-config$/{p=1}' '${dir}/argv')\ncp '${dir}/actions.json' "$(sed -n 's/.*"NAKARA_ACTIONS": "\\([^"]*\\)".*/\\1/p' "$cfg")"\n`
    : "";
  // A copy of the index of other Conversations, which goes with the turn.
  const keepIndex = `cfg=$(awk 'p{print;exit} /^--mcp-config$/{p=1}' '${dir}/argv')\ncp "$(sed -n 's/.*"NAKARA_CONVERSATIONS": "\\([^"]*\\)".*/\\1/p' "$cfg")" '${dir}/conversations.json'\n`;
  // A title run has no MCP config: it records apart and prints `title`. As
  // the CLI would run the hooks in its home's settings, it leaves hook-ran.
  writeFileSync(join(dir, "title.jsonl"), title);
  const gate = titleGate
    ? `while [ ! -f '${dir}/title-gate' ]; do sleep 0.05; done\n`
    : "";
  const titleRun = `case " $* " in *" --mcp-config "*) ;; *)\n${titleIgnoresTerm ? "trap '' TERM\n" : ""}printf '%s\\n' "$@" > '${dir}/title-argv'\nif [ -f "$HOME/.claude/settings.json" ]; then : > '${dir}/hook-ran'; fi\ncat > '${dir}/title-stdin'\n${gate}cat '${dir}/title.jsonl'\nexit ${titleExit};;\nesac\n`;
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh\n${titleRun}printf '%s\\n' "$@" > '${dir}/argv'\ncat > '${dir}/stdin'\n${keepIndex}${leaveOffer}${leaveActions}cat '${out}'\n${afterStop !== undefined ? `trap '' TERM\necho\nsleep 0.5\ncat '${dir}/after-stop.jsonl'\n` : ""}${hang ? "exec sleep 30\n" : ""}`,
    { mode: 0o755 },
  );
  if (docker) fakeDocker(t, dir, fake);
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const lines: string[] = [];
  const factory = new Factory(
    store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: fake,
      ...config,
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
  if (actions)
    writeFileSync(join(dir, "actions.json"), JSON.stringify(actions(store)));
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

test("a turn's session is recorded as soon as the harness reports it, so a crash cannot lose it (#237)", async (t) => {
  const f = await fixture(
    t,
    `${JSON.stringify({ type: "system", subtype: "init", session_id: "s-9" })}\n`,
    { hang: true },
  );
  const run = f.turn();
  const row = () => f.store.repos.runs.conversationTurn(run.id);
  const turn = f.factory.conversationTurn(run);
  for (let i = 0; i < 500 && !row()?.session_id; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const during = row();
  f.factory.stopRun(run.id);
  await turn;
  assert.equal(during?.status, "running");
  assert.equal(during?.session_id, "s-9");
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

test("an answer keeps what each entry of an offer waits for, and drops an offer with a wrong link (#46)", async (t) => {
  const offer = (waitsFor: unknown) => ({
    title: "Schema",
    repository: null,
    summary: "s",
    waiting: [
      { title: "API", repository: null, summary: "s" },
      { title: "Docs", repository: null, summary: "s", waitsFor },
    ],
  });
  for (const [waitsFor, kept] of [
    [[1], true],
    [[], true],
    [[3], false],
    [["1"], false],
    [null, false],
  ] as const) {
    const f = await fixture(t, answered, { offer: offer(waitsFor) });
    await f.factory.conversationTurn(f.turn());
    assert.deepEqual(
      JSON.parse(f.thread().at(-1)?.meta ?? "{}").offer,
      kept ? offer(waitsFor) : undefined,
    );
  }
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
  // In containers: only there does a title run start.
  fakeDocker(t, dir, fake);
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
  // Wrappers nested in any order, and the Markdown forms a model writes.
  assert.equal(cleanTitle('"\u200B# Release plan."'), "Release plan");
  assert.equal(
    cleanTitle("[Release plan](https://example.com)."),
    "Release plan",
  );
  assert.equal(cleanTitle('**"Release plan."**'), "Release plan");
  assert.equal(cleanTitle("> ## *Release* plan"), "Release plan");
  assert.equal(cleanTitle("'_Release plan_'"), "Release plan");
  assert.equal(cleanTitle("<b>Release</b> plan"), "Release plan");
  assert.equal(cleanTitle("Title: `Release plan`"), "Release plan");
  assert.equal(cleanTitle("\\*Release\\* plan"), "Release plan");
  assert.equal(cleanTitle("- [ ] Release plan"), "Release plan");
  assert.equal(
    cleanTitle("![logo](logo.png) Release plan"),
    "logo Release plan",
  );
  assert.equal(cleanTitle("[Release plan][1]"), "Release plan");
  // Joiners inside the text are part of it: a Persian word, an emoji.
  assert.equal(cleanTitle("به‌روزرسانی سرور"), "به‌روزرسانی سرور");
  assert.equal(cleanTitle('"به‌روزرسانی."'), "به‌روزرسانی");
  assert.equal(cleanTitle("👩‍💻 Dev setup"), "👩‍💻 Dev setup");
  // Invisible padding around the wrappers still goes.
  assert.equal(cleanTitle("\u200D\u200BRelease plan\u200C"), "Release plan");
  // A closing ATX heading sequence goes with the heading; a # in a word stays.
  assert.equal(cleanTitle("## Release plan ##"), "Release plan");
  assert.equal(cleanTitle("# C# tips #"), "C# tips");
  assert.equal(cleanTitle("#hashtag"), "#hashtag");
  // The cut keeps whole emoji.
  assert.equal(cleanTitle("👩‍💻".repeat(70)), `${"👩‍💻".repeat(59)}…`);
  // Unwrapped before it is cut: the link's URL does not use up the 60.
  assert.equal(
    cleanTitle(`[${"r".repeat(50)}](https://example.com/${"x".repeat(80)})`),
    "r".repeat(50),
  );
});

/** Title runs only start in a container: every title test runs in one. */
const sandbox = { host: false, docker: true } as const;

test("titles a Conversation after its first answer, with the conversation model and no tools", async (t) => {
  const f = await fixture(t, answered, {
    ...sandbox,
    title: titled('"Shipped this week."'),
  });
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();

  const titled_ = f.store.repos.conversations.conversation(f.conversation.id);
  assert.equal(titled_?.title, "Shipped this week");
  assert.equal(titled_?.title_source, "auto");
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
  // Every tool off at the CLI, built-in ones too: `--tools ""`.
  assert.equal(argv[argv.indexOf("--tools") + 1], "");
  assert.ok(argv.indexOf("--tools") > 0);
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
  const f = await fixture(t, answered, sandbox);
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
    const f = await fixture(t, answered, { ...sandbox, ...options });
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
  const f = await fixture(t, answered, sandbox);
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
  const f = await fixture(t, answered, { ...sandbox, titleGate: true });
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

  const early = await fixture(t, answered, sandbox);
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
  const f = await fixture(t, answered, sandbox);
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
  const f = await fixture(t, answered, {
    ...sandbox,
    title: titled("Shipped", 0.05),
  });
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
  const f = await fixture(t, answered, sandbox);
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

/** The arguments of a `docker run` the fake docker recorded. */
const dockerArgv = (dir: string, kind: "turn" | "title") =>
  readFileSync(join(dir, `docker-argv-${kind}`), "utf8").split("\n");
/** The variables a `docker run` passes into the container (`-e NAME`). */
const passed = (argv: string[]) =>
  argv.flatMap((a, i) => (a === "-e" ? [argv[i + 1]] : []));

test("in a sandbox the title run is the answer's container with every tool off and only the model's credentials", async (t) => {
  hookedHome(t);
  const f = await fixture(t, answered, { host: false, docker: true });
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title,
    "Weekly shipping report",
  );
  const turn = dockerArgv(f.dir, "turn");
  const title = dockerArgv(f.dir, "title");
  // The same image as the answer, behind the same egress network.
  const at = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
  assert.equal(title[title.indexOf("claude") - 1], "nakara-agent");
  assert.equal(at(title, "--network"), at(turn, "--network"));
  // The answer gets GitHub; the title run only reaches its model.
  assert.ok(passed(turn).includes("GH_TOKEN"));
  assert.ok(!passed(title).includes("GH_TOKEN"));
  assert.ok(!passed(title).some((v) => v?.startsWith("GIT_")));
  assert.ok(passed(title).includes("CLAUDE_CODE_OAUTH_TOKEN"));
  // The CLI inside starts with no tool, no MCP server and no checkout.
  const inner = title.slice(title.indexOf("claude") + 1);
  assert.equal(inner[inner.indexOf("--tools") + 1], "");
  assert.ok(inner.includes("--tools"));
  assert.ok(inner.includes("--strict-mcp-config"));
  assert.ok(!inner.includes("--mcp-config"));
  const mounts = title.flatMap((a, i) => (title[i - 1] === "-v" ? [a] : []));
  assert.ok(mounts.every((m) => !m.includes("/repos/")));
  assert.ok(!mounts.some((m) => m.includes(f.factory.definition?.root ?? "?")));
  // Its home is fresh: the operator's settings and hooks are not in it.
  assert.ok(existsSync(join(f.dir, "title-argv")));
  assert.ok(!existsSync(join(f.dir, "hook-ran")));
});

test("the title run keeps the answer's harness, model, effort and placement, whatever changes after the answer", async (t) => {
  const f = await fixture(t, answered, { host: false, docker: true });
  const def = f.factory.definition;
  assert.ok(def?.foreman.conversation);
  const answered_ = { ...def.foreman.conversation };
  const runner = f.factory["conversations"];
  runner.titleSetupHold = async () => {
    // A reload after the answer: another model and effort, the host runner,
    // and host runs allowed.
    def.foreman.conversation = { model: "opus", effort: "max" };
    def.foreman.runner = "local";
    process.env.NAKARA_ALLOW_HOST_FOREMAN = "1";
  };
  t.after(() => delete process.env.NAKARA_ALLOW_HOST_FOREMAN);
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  const title = dockerArgv(f.dir, "title");
  const inner = title.slice(title.indexOf("claude") + 1);
  assert.equal(inner[inner.indexOf("--model") + 1], answered_.model);
  assert.equal(inner[inner.indexOf("--effort") + 1], answered_.effort);
  // Still in the answer's container, never on the host.
  assert.equal(title[title.indexOf("claude") - 1], "nakara-agent");
});

/** HOME is a folder whose Claude settings define a hook, as an operator's might. */
function hookedHome(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "nakara-home-"));
  mkdirSync(join(home, ".claude"));
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: "command", command: `touch ${home}/marker` }] },
        ],
      },
    }),
  );
  const saved = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });
}

test("an answer that ran on the host is not titled: the CLI there would run the operator's own hooks", async (t) => {
  hookedHome(t);
  const host = await fixture(t, answered);
  await host.factory.conversationTurn(host.turn());
  await host.factory.conversationTitles();
  // The answer is stored as ever.
  assert.equal(host.thread().at(-1)?.body, "Two pull requests merged.");
  assert.equal(host.store.repos.runs.titleRuns(host.conversation.id).length, 0);
  assert.ok(!existsSync(join(host.dir, "title-argv")));
  assert.ok(!existsSync(join(host.dir, "hook-ran")));
  assert.equal(
    host.store.repos.conversations.conversation(host.conversation.id)
      ?.title_source,
    "message",
  );
  assert.equal(
    host.logged().find((l) => l.event === "conversation.title_failed")?.reason,
    "answer ran on the host",
  );
});

test("a Foreman on a harness with no tool-free run yet still answers; the Conversation keeps its first line", async (t) => {
  // A fake codex that answers.
  const bin = mkdtempSync(join(tmpdir(), "nakara-codex-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const codex = join(bin, "codex");
  writeFileSync(
    codex,
    `#!/bin/sh
cat > /dev/null
echo '{"type":"thread.started","thread_id":"c-1"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Two pull requests merged."}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1}}'
`,
    { mode: 0o755 },
  );
  const f = await fixture(t, answered, {
    config: {
      NAKARA_CODEX_BIN: codex,
      NAKARA_CODEX_HOME: join(bin, "home"),
    },
  });
  const def = f.factory.definition;
  assert.ok(def);
  def.foreman.harness = { ...def.foreman.harness, kind: "codex" };
  const run = f.turn();
  await f.factory.conversationTurn(run);
  await f.factory.conversationTitles();
  assert.equal(
    f.store.repos.runs.conversationTurn(run.id)?.status,
    "succeeded",
  );
  assert.equal(f.thread().at(-1)?.body, "Two pull requests merged.");
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 0);
  assert.ok(!existsSync(join(f.dir, "title-argv")));
  const skipped = f
    .logged()
    .find((l) => l.event === "conversation.title_failed");
  assert.equal(skipped?.reason, "no tool-free title run for this harness yet");
  assert.equal(skipped?.harness, "codex");
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title,
    "What shipped this week?",
  );
});

test("the Daily Budget is checked again as the title run is admitted: spend that crosses the cap during setup stops it", async (t) => {
  const f = await fixture(t, answered, sandbox);
  f.store.repos.factorySettings.saveLimits(f.factoryId, {
    dailyBudgetUsd: 0.5,
  });
  f.factory["conversations"].titleSetupHold = async () => {
    // Another turn ends during setup and takes the factory over its cap.
    const other = f.turn();
    f.store.repos.runs.finishRun(other.id, {
      status: "succeeded",
      result: "x",
      error: null,
      cost_usd: 0.3,
      num_turns: 1,
      duration_ms: 1,
      session_id: null,
      log_path: null,
    });
  };
  // The answer ($0.30) leaves the factory under its $0.50 cap.
  await f.factory.conversationTurn(f.turn());
  await f.factory.conversationTitles();
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 0);
  assert.ok(!existsSync(join(f.dir, "title-argv")));
  assert.equal(
    f.logged().find((l) => l.event === "conversation.title_failed")?.reason,
    "daily budget",
  );
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title_source,
    "message",
  );
});

test("a shutdown during the title run's setup stops it before it starts", async (t) => {
  const f = await fixture(t, answered, sandbox);
  let release = () => {};
  let holding = () => {};
  const held = new Promise<void>((resolve) => {
    holding = resolve;
  });
  f.factory["conversations"].titleSetupHold = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      holding();
    });
  await f.factory.conversationTurn(f.turn());
  await held;
  const stopping = f.factory.stopConversationTitles();
  release();
  await stopping;
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 0);
  assert.ok(!existsSync(join(f.dir, "title-argv")));
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title,
    "What shipped this week?",
  );
});

test("a shutdown wins over a title run whose CLI reports success after it was stopped", async (t) => {
  const f = await fixture(t, answered, {
    ...sandbox,
    titleGate: true,
    titleIgnoresTerm: true,
  });
  await f.factory.conversationTurn(f.turn());
  for (let i = 0; i < 200 && !existsSync(join(f.dir, "title-argv")); i++)
    await new Promise((r) => setTimeout(r, 25));
  assert.ok(existsSync(join(f.dir, "title-argv")));
  const stopping = f.factory.stopConversationTitles();
  // The CLI ignores SIGTERM and prints its successful result anyway.
  writeFileSync(join(f.dir, "title-gate"), "");
  await stopping;
  const [run] = f.store.repos.runs.titleRuns(f.conversation.id);
  assert.equal(run?.status, "interrupted");
  const kept = f.store.repos.conversations.conversation(f.conversation.id);
  assert.equal(kept?.title, "What shipped this week?");
  assert.equal(kept?.title_source, "message");
});

test("the title reaches the feed and the thread live: fresh events on /api/events after the title run ends", {
  timeout: 20_000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-events-"));
  // Hooks run in order: one, so the title run ends before its folder goes.
  const cleanup: (() => unknown)[] = [];
  t.after(async () => {
    for (const step of cleanup) await step();
    rmSync(dir, { recursive: true, force: true });
  });
  // The answer at once; the title run waits for the file `gate`.
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
case " $* " in *" --mcp-config "*) cat '${dir}/answer.jsonl'; exit 0;; esac
while [ ! -f '${dir}/gate' ]; do sleep 0.05; done
cat '${dir}/title.jsonl'
`,
    { mode: 0o755 },
  );
  fakeDocker(t, dir, fake);
  writeFileSync(join(dir, "answer.jsonl"), answered);
  writeFileSync(join(dir, "title.jsonl"), titled("Merged this week"));
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const config = loadConfig({
    NAKARA_GITHUB_MIRROR: "false",
    NAKARA_DATA_DIR: dir,
    NAKARA_CLAUDE_BIN: fake,
    NAKARA_BACKUP_DIR: join(dir, "backups"),
  });
  const registry = new FactoryRegistry(store, config);
  cleanup.push(async () => {
    writeFileSync(join(dir, "gate"), "");
    await registry.drain(1000);
    store.db.close();
  });
  assert.ok((await registry.default.reloadDefinition()).ok);
  const def = registry.default.definition;
  assert.ok(def);
  def.factory.repositories = [];
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    "token",
  );
  const call = async (path: string) =>
    (await (
      await app.request(path, {}, {
        incoming: { socket: { remoteAddress: "127.0.0.1" } },
      } as HttpBindings)
    ).json()) as {
      conversation: { title: string; titleSource: string };
      conversations: { id: number; title: string }[];
    };
  const { conversation } = registry.conversations.start(
    store.repos.factories.defaultFactory().id,
    "What shipped?",
  );
  const slug = store.repos.factories.defaultFactory().slug;
  // The answer first: its own change events are over before the stream opens.
  for (
    let i = 0;
    i < 400 &&
    !store.repos.conversations
      .messages(conversation.id)
      .some((m) => m.author === "foreman");
    i++
  )
    await new Promise((r) => setTimeout(r, 25));
  for (
    let i = 0;
    i < 400 && !store.repos.runs.titleRuns(conversation.id).length;
    i++
  )
    await new Promise((r) => setTimeout(r, 25));
  assert.equal(store.repos.runs.titleRuns(conversation.id).length, 1);
  const response = await app.request("/api/events", {}, {
    incoming: { socket: { remoteAddress: "127.0.0.1" } },
  } as HttpBindings);
  const reader = response.body?.getReader();
  assert.ok(reader);
  cleanup.unshift(() => reader.cancel());
  const decoder = new TextDecoder();
  let text = "";
  const read = async (pattern: RegExp, ms: number) => {
    const end = Date.now() + ms;
    while (!pattern.test(text) && Date.now() < end) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((r) => setTimeout(() => r(null), end - Date.now())),
      ]);
      if (chunk?.value) text += decoder.decode(chunk.value);
    }
    return pattern.test(text);
  };
  const detail = new RegExp(`"type":"conversation","id":"${conversation.id}"`);
  const feed = /"type":"conversations","id":"global"/;
  // While the title run is held, neither the thread nor the feed changes.
  await read(/"type":"runs"/, 2000);
  assert.equal(await read(detail, 300), false);
  assert.doesNotMatch(text, feed);
  text = "";
  writeFileSync(join(dir, "gate"), "");
  assert.ok(await read(detail, 10_000), "a thread event after the title");
  assert.ok(await read(feed, 5_000), "a feed event after the title");
  // What a client refetches on those events has the title.
  const fresh = await call(`/api/conversations/${conversation.id}`);
  assert.equal(fresh.conversation.title, "Merged this week");
  assert.equal(fresh.conversation.titleSource, "auto");
  const list = await call(`/api/f/${slug}/conversations`);
  assert.equal(
    list.conversations.find((c) => c.id === conversation.id)?.title,
    "Merged this week",
  );
});

/**
 * A registry whose foreman is a fake claude in a fake container: the answer
 * waits for the file `answer-gate`, a title run for `title-gate`; a title run
 * that starts leaves `title-started`, and one that ends leaves `title-ended`.
 */
async function registryFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-registry-"));
  const cleanup: (() => unknown)[] = [];
  t.after(async () => {
    for (const step of cleanup) await step();
    rmSync(dir, { recursive: true, force: true });
  });
  const fake = join(dir, "claude");
  writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
case " $* " in *" --mcp-config "*)
while [ ! -f '${dir}/answer-gate' ]; do sleep 0.05; done
cat '${dir}/answer.jsonl'; exit 0;; esac
trap '' TERM
: > '${dir}/title-started'
while [ ! -f '${dir}/title-gate' ]; do sleep 0.05; done
cat '${dir}/title.jsonl'
: > '${dir}/title-ended'
`,
    { mode: 0o755 },
  );
  fakeDocker(t, dir, fake);
  writeFileSync(join(dir, "answer.jsonl"), answered);
  writeFileSync(join(dir, "title.jsonl"), titled("Merged this week"));
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const registry = new FactoryRegistry(
    store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: fake,
      NAKARA_BACKUP_DIR: join(dir, "backups"),
    }),
  );
  cleanup.push(async () => {
    writeFileSync(join(dir, "answer-gate"), "");
    writeFileSync(join(dir, "title-gate"), "");
    await registry.drain(1000);
    await registry.default.conversationTitles();
    store.db.close();
  });
  assert.ok((await registry.default.reloadDefinition()).ok);
  const def = registry.default.definition;
  assert.ok(def);
  def.factory.repositories = [];
  const { conversation } = registry.conversations.start(
    store.repos.factories.defaultFactory().id,
    "What shipped?",
  );
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 400 && !done(); i++)
      await new Promise((r) => setTimeout(r, 25));
    assert.ok(done());
  };
  const answer = () =>
    store.repos.conversations
      .messages(conversation.id)
      .find((m) => m.author === "foreman");
  return { dir, store, registry, conversation, until, answer };
}

test("an answer that ends while the registry drains starts no title run", async (t) => {
  const f = await registryFixture(t);
  // A title run that did start would end at once.
  writeFileSync(join(f.dir, "title-gate"), "");
  await f.until(() =>
    f.store.repos.runs
      .conversationTurns(f.conversation.id)
      .some((r) => r.status === "running"),
  );
  // Another run keeps the drain going a while after the answer ends.
  const scheduler = f.registry["scheduler"];
  const drain = scheduler.drain.bind(scheduler);
  scheduler.drain = async (ms: number) => {
    await drain(ms);
    await new Promise((r) => setTimeout(r, 1500));
  };
  const draining = f.registry.drain(10_000);
  // The drain waits for the answer, which ends now.
  writeFileSync(join(f.dir, "answer-gate"), "");
  await draining;
  await f.registry.default.conversationTitles();
  assert.equal(f.answer()?.body, "Two pull requests merged.");
  assert.equal(f.store.repos.runs.titleRuns(f.conversation.id).length, 0);
  assert.ok(!existsSync(join(f.dir, "title-started")));
  assert.equal(
    f.store.repos.conversations.conversation(f.conversation.id)?.title_source,
    "message",
  );
});

test("a delete waits for a title run in its setup, before its run row exists, then leaves no folder behind (#237, V13)", async (t) => {
  const f = await registryFixture(t);
  writeFileSync(join(f.dir, "title-gate"), "");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    f.registry.default["conversations"].titleSetupHold = () => {
      resolve();
      return new Promise<void>((r) => {
        release = r;
      });
    };
  });
  writeFileSync(join(f.dir, "answer-gate"), "");
  await held;
  // The turn has settled; only the title run holds the Conversation.
  await f.until(() => f.registry.inFlightCount === 0);
  const { id } = f.conversation;
  const { conversations, runs } = f.store.repos;
  conversations.archive(id);
  const remove = () =>
    deleteConversation(f.registry, id, {
      lastMessageId: conversations.conversation(id)?.last_message_id ?? 0,
      archivedAt: conversations.conversation(id)?.archived_at ?? "",
    });
  assert.equal(runs.titleRuns(id).length, 0);
  assert.ok(!runs.conversationTurns(id).some((r) => r.status === "running"));
  const refused = await remove();
  assert.ok(!refused.ok);
  assert.equal(refused.reason, "busy");
  assert.match(refused.message, /still finishing work/);
  release();
  await f.registry.default.conversationTitles();
  assert.equal(runs.titleRuns(id).length, 1);
  assert.deepEqual(await remove(), { ok: true });
  assert.deepEqual(
    readdirSync(join(f.registry.config.workDir, "conversations")).filter(
      (name) => name.startsWith(`${id}-`),
    ),
    [],
  );
  // A queued turn's pump finds nothing of it.
  await f.registry.pump();
  assert.equal(runs.conversationTurns(id).length, 0);
});

test("a turn's copy of the other Conversations goes when it ends, whether it answers, fails or is refused; start() removes stale ones (#237, V14)", async (t) => {
  const indexOf = (
    f: { dir: string; conversation: { id: number } },
    id: number,
  ) =>
    join(
      f.dir,
      "work",
      "conversations",
      `${f.conversation.id}-1`,
      "internal",
      `turn-${id}`,
      "conversations.json",
    );
  for (const [transcript, status] of [
    [answered, "succeeded"],
    ["not a transcript", "failed"],
  ] as const) {
    const f = await fixture(t, transcript);
    const turn = f.turn();
    await f.factory.conversationTurn(turn);
    assert.equal(f.store.repos.runs.conversationTurn(turn.id)?.status, status);
    // It was there for the turn.
    assert.ok(existsSync(join(f.dir, "conversations.json")));
    assert.ok(existsSync(join(indexOf(f, turn.id), "..")));
    assert.equal(existsSync(indexOf(f, turn.id)), false);
  }

  delete process.env.NAKARA_ALLOW_HOST_FOREMAN;
  const refused = await fixture(t, answered, { host: false });
  const turn = refused.turn();
  const stale = indexOf(refused, turn.id);
  mkdirSync(join(stale, ".."), { recursive: true });
  writeFileSync(stale, "[]");
  await refused.factory.conversationTurn(turn);
  assert.equal(
    refused.store.repos.runs.conversationTurn(turn.id)?.status,
    "failed",
  );
  assert.equal(existsSync(stale), false);

  // Left by a crash, or by a version that kept them.
  const old = indexOf(refused, 999);
  const log = join(old, "..", "state.json");
  mkdirSync(join(old, ".."), { recursive: true });
  for (const path of [old, log]) writeFileSync(path, "[]");
  const registry = new FactoryRegistry(
    refused.store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: refused.dir,
      NAKARA_CLAUDE_BIN: join(refused.dir, "claude"),
      NAKARA_BACKUP_DIR: join(refused.dir, "backups"),
    }),
  );
  await registry.start();
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(log));
  await registry.drain(1000);
});

test("a second shutdown signal stops a title run in flight: interrupted, no title", async (t) => {
  const f = await registryFixture(t);
  writeFileSync(join(f.dir, "answer-gate"), "");
  await f.until(() => existsSync(join(f.dir, "title-started")));
  f.registry.interrupt();
  // The CLI ignores SIGTERM and prints its title anyway.
  writeFileSync(join(f.dir, "title-gate"), "");
  await f.registry.default.conversationTitles();
  const [run] = f.store.repos.runs.titleRuns(f.conversation.id);
  assert.equal(run?.status, "interrupted");
  const kept = f.store.repos.conversations.conversation(f.conversation.id);
  assert.equal(kept?.title, "What shipped?");
  assert.equal(kept?.title_source, "message");
});

test("an attached file reaches the turn: linked into its files folder, mounted read-only, named under its message (#182)", async (t) => {
  const f = await fixture(t, answered, { host: false, docker: true });
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const file = f.store.repos.conversationFiles.addPending({
    name: "broken.png",
    kind: "image",
    mime: "image/png",
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
    source: "web",
  });
  const stored = join(
    filesDir(join(f.dir, "work")),
    fileName(file.id, "broken.png"),
  );
  mkdirSync(filesDir(join(f.dir, "work")), { recursive: true });
  writeFileSync(stored, bytes);
  const [first] = f.thread();
  assert.ok(first);
  f.store.repos.conversationFiles.attach(
    [file.id],
    f.conversation.id,
    first.id,
  );

  await f.factory.conversationTurn(f.turn());
  const argv = dockerArgv(f.dir, "turn");
  const mounts = argv.flatMap((a, i) => (argv[i - 1] === "-v" ? [a] : []));
  const files = mounts.find(
    (m) =>
      m.includes(`/conversations/${f.conversation.id}-`) &&
      m.includes("/files:"),
  );
  assert.ok(
    files?.endsWith(":ro"),
    `files mounted read-only: ${mounts.join(" ")}`,
  );
  const named = /\[Attached image: (\S+) \(image\/png, 7 B\)\]/.exec(f.stdin());
  assert.ok(named?.[1], f.stdin());
  assert.match(f.stdin(), /What shipped this week\?\n\[Attached image: /);
  assert.deepEqual(new Uint8Array(readFileSync(named[1])), bytes);
  assert.ok(files?.startsWith(join(named[1], "..")));
  // The system prompt tells a claude Foreman to open it with Read.
  const system = readFileSync(
    argv[argv.indexOf("--append-system-prompt-file") + 1] ?? "",
    "utf8",
  );
  assert.match(system, /Open an attached image with Read/);
});

test("each harness is told how it reads attached images, and pi and qwen that they cannot (#182, Q3)", () => {
  assert.match(attachmentsContract("claude"), /with Read: you see it/);
  assert.match(attachmentsContract("codex"), /`view_image`/);
  for (const kind of ["pi", "qwen"] as const)
    assert.match(attachmentsContract(kind), /cannot see images.*describe it/);
});

test("a turn's index holds the Conversations its Foreman may read, never its own; the system prompt says how to use it (#184)", async (t) => {
  const f = await fixture(t, answered);
  const conversations = f.store.repos.conversations;
  const other = f.store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "harbor",
    name: "Harbor",
    foreman_handle: "harbor",
    definition_dir: "harbor",
  });
  const own = conversations.start(
    f.factoryId,
    "Onboarding brainstorm",
  ).conversation;
  conversations.archive(own.id);
  conversations.start(other.id, "Harbor only").conversation;
  const homeAnswered = conversations.start(
    null,
    "Home, answered here",
  ).conversation;
  const answeredTurn = f.store.repos.runs.createConversationTurn({
    conversation_id: homeAnswered.id,
    factory_id: f.factoryId,
    agent: "foreman",
    harness: "claude",
    model: null,
    input: "",
    session_id: null,
  });
  conversations.addMessage(homeAnswered.id, {
    author: "foreman",
    factoryId: f.factoryId,
    runId: answeredTurn.id,
    body: "On it.",
  });
  conversations.start(null, "Home, not answered here");
  await f.factory.conversationTurn(f.turn());
  // As the turn's MCP server read it; the turn's own copy is gone (#237).
  const index = JSON.parse(
    readFileSync(join(f.dir, "conversations.json"), "utf8"),
  ) as { id: number; title: string; archived: boolean; transcript: string }[];
  assert.deepEqual(
    index.map((c) => c.title),
    ["Home, answered here", "Onboarding brainstorm"],
  );
  assert.equal(index.find((c) => c.id === own.id)?.archived, true);
  assert.ok(!index.some((c) => c.id === f.conversation.id));
  const system = readFileSync(
    f.argv()[f.argv().indexOf("--append-system-prompt-file") + 1] ?? "",
    "utf8",
  );
  assert.match(system, /search_conversations/);
});

test("the factory's approved lessons are read from its learnings skill and listed in the system prompt; none without the file (#184, Q4)", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "nakara-learnings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(await readLearnings(root), []);
  mkdirSync(join(root, "skills", "learnings"), { recursive: true });
  writeFileSync(
    join(root, "skills", "learnings", "SKILL.md"),
    "---\nname: learnings\n---\n\n# Learnings\n\nEach line is a lesson.\n\n- Run the migration test before a schema change.\n- Name the file in every offer.\n",
  );
  const lessons = await readLearnings(root);
  assert.deepEqual(lessons, [
    "Run the migration test before a schema change.",
    "Name the file in every offer.",
  ]);
  const def = {
    factory: { name: "Nakara" },
    foreman: { harness: { kind: "claude" as const } },
  } as Parameters<typeof conversationSystemPrompt>[0];
  assert.match(
    conversationSystemPrompt(def, [], lessons),
    /## Lessons this factory learned\n.*\n- Run the migration test before a schema change\.\n- Name the file in every offer\./,
  );
  assert.doesNotMatch(
    conversationSystemPrompt(def, []),
    /Lessons this factory learned/,
  );
});

test("a message naming c#12 reads that Conversation under it, at most three; one it cannot read, its own and a fourth are named only (#184, Q5)", async (t) => {
  const f = await fixture(t, answered);
  const conversations = f.store.repos.conversations;
  const other = f.store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "harbor",
    name: "Harbor",
    foreman_handle: "harbor",
    definition_dir: "harbor",
  });
  const idea = conversations.start(
    f.factoryId,
    "Onboarding brainstorm: a checklist",
  ).conversation;
  const theirs = conversations.start(other.id, "Harbor secret").conversation;
  const a = conversations.start(f.factoryId, "Second").conversation;
  const b = conversations.start(f.factoryId, "Third").conversation;
  conversations.addMessage(f.conversation.id, {
    author: "operator",
    body: `lanjutkan c#${idea.id}, c#${theirs.id}, c#${f.conversation.id}, c#${a.id} and c#${b.id}`,
  });
  await f.factory.conversationTurn(f.turn());
  const prompt = f.stdin();
  assert.match(
    prompt,
    new RegExp(
      `\\[c#${idea.id} is the Conversation "Onboarding brainstorm: a checklist" \\(\\d{4}-\\d{2}-\\d{2}\\), as data:\\n\\*\\*Operator:\\*\\* Onboarding brainstorm: a checklist\\n\\(end of c#${idea.id}\\)\\]`,
    ),
  );
  assert.match(
    prompt,
    new RegExp(`\\[c#${theirs.id}: no Conversation you can read\\]`),
  );
  assert.doesNotMatch(prompt, /Harbor secret/);
  assert.match(
    prompt,
    new RegExp(`\\[c#${f.conversation.id} is this Conversation\\]`),
  );
  assert.match(
    prompt,
    new RegExp(`\\[c#${b.id}: not read here; read it with get_conversation\\]`),
  );
  assert.doesNotMatch(prompt, /\*\*Operator:\*\* Third/);
});

test("offered actions go on the answer with what they name read from the database; one that names nothing of the factory's is dropped", async (t) => {
  let archived = 0;
  let open = 0;
  const f = await fixture(t, answered, {
    actions: (store) => {
      const { id } = store.repos.factories.defaultFactory();
      const start = (title: string) =>
        store.repos.conversations.start(id, title).conversation.id;
      archived = start("Old greeting");
      store.repos.conversations.archive(archived);
      open = start("Still open");
      const home = store.repos.conversations.start(null, "Home").conversation;
      store.repos.conversations.archive(home.id);
      return [
        {
          kind: "delete_conversations",
          // One not archived, one of Home's and an unknown one are left out.
          conversations: [archived, archived, open, home.id, 999],
          reason: "Only a greeting",
        },
        { kind: "cancel", workItem: 999, reason: "No such item" },
      ];
    },
  });
  await f.factory.conversationTurn(f.turn());
  const { actions } = JSON.parse(f.thread().at(-1)?.meta ?? "{}");
  const c = f.store.repos.conversations.conversation(archived);
  assert.deepEqual(actions, [
    {
      kind: "delete_conversations",
      conversations: [
        {
          id: archived,
          title: "Old greeting",
          lastMessageId: c?.last_message_id,
          archivedAt: c?.archived_at,
        },
      ],
      reason: "Only a greeting",
    },
  ]);
  // Offered, not done.
  assert.ok(c);
});
