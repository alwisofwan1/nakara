import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext, test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { GithubPoller } from "../intake/github.ts";
import { deliverLinks } from "../orchestrator/links.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { type ReportDto, readReport } from "./report.ts";
import { conversationDirs } from "../runner/workspace.ts";
import type {
  ConversationDetailDto,
  ConversationMessageDto,
  ConversationSummaryDto,
  DeleteArchivedDto,
  DeletePreviewDto,
} from "./conversations.ts";
import { createApp } from "./test-support.ts";

/** A response body as the tests read it; each assertion names the fields it expects. */
// biome-ignore lint/suspicious/noExplicitAny: JSON read field by field in assertions.
type Body = any;

const bindings = () =>
  ({ incoming: { socket: { remoteAddress: "127.0.0.1" } } }) as HttpBindings;

// Never the default data directory: a delete removes files from it (#237).
const DATA = mkdtempSync(join(tmpdir(), "nakara-conversations-data-"));
after(() => rmSync(DATA, { recursive: true, force: true }));

/** An API over a registry whose scheduler never runs: turns stay queued for the test to read. */
function fixture(dataDir?: string, seed?: (store: Store) => void) {
  const config = loadConfig({
    NAKARA_DATA_DIR: dataDir ?? mkdtempSync(join(DATA, "f-")),
    NAKARA_BACKUP_DIR: join(tmpdir(), `nakara-conversations-${process.pid}`),
  });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  seed?.(store);
  const registry = new FactoryRegistry(store, config);
  registry.pump = async () => {};
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    "token",
  );
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await app.request(
      `/api${path}`,
      {
        ...init,
        headers: { "content-type": "application/json", ...init.headers },
      },
      bindings(),
    );
    return { status: response.status, body: (await response.json()) as Body };
  };
  const post = (path: string, message: unknown) =>
    call(path, { method: "POST", body: JSON.stringify({ message }) });
  const slug = store.repos.factories.defaultFactory().slug;
  return { config, store, registry, app, call, post, slug };
}

test("starting a Conversation stores the message and queues one turn for the factory's Foreman", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "What is open?");
  assert.equal(started.status, 201);
  assert.equal(started.body.conversation.factory, f.slug);
  assert.equal(started.body.conversation.title, "What is open?");
  assert.equal(started.body.message.author, "operator");
  assert.equal(started.body.turns.length, 1);
  const turn = f.store.repos.runs.conversationTurn(started.body.turns[0]);
  assert.equal(turn?.status, "queued");
  assert.equal(turn?.conversation_id, started.body.conversation.id);

  const feed = await f.call(`/f/${f.slug}/conversations`);
  assert.equal(feed.status, 200);
  const [summary] = feed.body.conversations as ConversationSummaryDto[];
  assert.equal(summary?.id, started.body.conversation.id);
  assert.equal(summary?.replyCount, 0);
  assert.equal(summary?.lastMessage?.body, "What is open?");
});

test("a factory without a definition holds the turn, and the Conversation says so", async () => {
  const f = fixture();
  // The fixture loads no definition, so the factory cannot start work.
  const started = await f.post(`/f/${f.slug}/conversations`, "Status?");
  const detail = await f.call(`/conversations/${started.body.conversation.id}`);
  const [question, notice] = (detail.body as ConversationDetailDto).messages;
  assert.equal(question?.author, "operator");
  assert.equal(notice?.author, "nakara");
  assert.match(
    notice?.body ?? "",
    /no valid definition loaded\. The Foreman answers once it can start\.$/,
  );
  assert.deepEqual(notice?.meta, {
    held: f.store.repos.factories.defaultFactory().id,
  });
});

test("at its Daily Budget a factory holds the turn until the reset, with a notice", async () => {
  const f = fixture();
  const factory = f.store.repos.factories.defaultFactory();
  f.registry.holdReason = (id) =>
    id === factory.id
      ? `${factory.name} has spent its Daily Budget ($5.00 of $5.00) until 2026-12-13T00:00:00.000Z`
      : null;
  const started = await f.post(`/f/${f.slug}/conversations`, "Status?");
  const detail = await f.call(`/conversations/${started.body.conversation.id}`);
  assert.match(
    (detail.body as ConversationDetailDto).messages.at(-1)?.body ?? "",
    /Daily Budget \(\$5\.00 of \$5\.00\) until 2026-12-13T00:00:00\.000Z/,
  );
  assert.equal(detail.body.turns[0].status, "queued");
});

test("a message while a turn waits adds no second turn: the waiting one reads both", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "First");
  const id = started.body.conversation.id;
  const second = await f.post(`/conversations/${id}/messages`, "Second");
  assert.equal(second.status, 201);
  assert.equal(second.body.message.body, "Second");
  assert.deepEqual(second.body.turns, []);
  // Once the waiting turn has run, the next message asks again.
  f.store.repos.runs.finishRun(started.body.turns[0], {
    status: "succeeded",
    result: "ok",
    error: null,
    cost_usd: 0,
    num_turns: 1,
    duration_ms: 1,
    session_id: "s-1",
    log_path: null,
  });
  const third = await f.post(`/conversations/${id}/messages`, "Third");
  assert.equal(third.body.turns.length, 1);
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.deepEqual(
    detail.messages.map((m) => m.body),
    ["First", "Second", "Third"],
  );
  assert.equal(detail.turns.length, 2);
  assert.deepEqual(detail.answering, [f.slug]);
});

test("the feed names the Foremen that answered, and a Conversation its factory's spend today", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const factory = f.store.repos.factories.defaultFactory();
  f.store.repos.factorySettings.saveLimits(factory.id, { dailyBudgetUsd: 5 });
  const started = await f.post(`/f/${f.slug}/conversations`, "What is open?");
  const id = started.body.conversation.id;
  const before = (await f.call(`/f/${f.slug}/conversations`)).body
    .conversations as ConversationSummaryDto[];
  assert.deepEqual(before[0]?.foremen, []);
  f.store.transaction(() => {
    f.store.repos.runs.finishRun(started.body.turns[0], {
      status: "succeeded",
      result: "Two items.",
      error: null,
      cost_usd: 0.25,
      num_turns: 1,
      duration_ms: 1,
      session_id: null,
      log_path: null,
    });
    f.store.repos.conversations.addMessage(id, {
      author: "foreman",
      factoryId: factory.id,
      runId: started.body.turns[0],
      body: "Two items.",
      meta: { tools: { mcp__nakara__list_work_items: 1 }, costUsd: 0.25 },
    });
  });
  const feed = (await f.call(`/f/${f.slug}/conversations`)).body
    .conversations as ConversationSummaryDto[];
  assert.deepEqual(feed[0]?.foremen, [f.slug]);
  assert.equal(feed[0]?.replyCount, 1);
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.deepEqual(detail.dailyBudget, { capUsd: 5, spentUsd: 0.25 });
  // Home spends no one factory's budget.
  const home = await f.post("/conversations", "Across factories");
  const homeDetail = (
    await f.call(`/conversations/${home.body.conversation.id}`)
  ).body as ConversationDetailDto;
  assert.equal(homeDetail.dailyBudget, null);
});

test("Home lists only its own Conversations and is answered by the factories taking part", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const docs = f.store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "docs",
    name: "Docs",
    definition_dir: "/tmp/docs",
  });
  await f.post(`/f/${f.slug}/conversations`, "In the factory");
  const home = await f.post("/conversations", "Across factories");
  assert.equal(home.status, 201);
  assert.equal(home.body.conversation.factory, null);
  const feed = await f.call("/conversations?home=1");
  assert.deepEqual(
    (feed.body.conversations as ConversationSummaryDto[]).map((c) => c.title),
    ["Across factories"],
  );
  assert.equal((await f.call("/conversations")).status, 400);
  // No Foreman is named, so none answers (#147).
  assert.deepEqual(home.body.turns, []);
  assert.ok(docs);
});

/** The fixture with a second factory, docs, and turns that never start. */
function twoFactories() {
  const f = fixture();
  f.registry.holdReason = () => null;
  const docs = f.store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "docs",
    name: "Docs",
    definition_dir: "/tmp/docs",
  });
  const turnsOf = (id: number) =>
    f.store.repos.runs
      .conversationTurns(id)
      .map((t) => ({ id: t.id, factory: t.factory_id }));
  const runs = () =>
    (
      f.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as {
        n: number;
      }
    ).n;
  return { ...f, docs, turnsOf, runs };
}

test("a Home message's @factory mentions each ask that Foreman, in mention order, each turn its own factory's", async () => {
  const f = twoFactories();
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const main = f.store.repos.factories.defaultFactory().id;
  const home = await f.post(
    "/conversations",
    "@docs @default what is blocked?",
  );
  assert.equal(home.status, 201);
  const id = home.body.conversation.id;
  const turns = f.turnsOf(id);
  assert.deepEqual(
    turns.map((t) => t.factory),
    [f.docs.id, main],
  );
  assert.deepEqual(
    home.body.turns,
    turns.map((t) => t.id),
  );
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.deepEqual(detail.answering, ["docs", f.slug]);

  // Once they answered, a follow-up without a mention goes to the Foremen taking part.
  const finish = (ids: number[]) => {
    for (const turn of ids)
      f.store.repos.runs.finishRun(turn, {
        status: "succeeded",
        result: "ok",
        error: null,
        cost_usd: 0,
        num_turns: 1,
        duration_ms: 1,
        session_id: null,
        log_path: null,
      });
  };
  finish(turns.map((t) => t.id));
  const next = await f.post(`/conversations/${id}/messages`, "And why?");
  assert.equal(next.body.turns.length, 2);
  finish(next.body.turns);
  // A mention narrows it to that Foreman.
  const narrowed = await f.post(
    `/conversations/${id}/messages`,
    "@docs only you",
  );
  assert.deepEqual(
    narrowed.body.turns.map(
      (turn: number) => f.store.repos.runs.conversationTurn(turn)?.factory_id,
    ),
    [f.docs.id],
  );
  // In a factory's Conversation, a mention of another factory asks that one.
  const there = await f.post(`/f/${f.slug}/conversations`, "@docs, your view?");
  assert.deepEqual(
    f.turnsOf(there.body.conversation.id).map((t) => t.factory),
    [f.docs.id],
  );
});

test("a Home message naming no Foreman: a number question gets the report, anything else asks who should answer; no Run", async () => {
  const f = twoFactories();
  const before = f.runs();
  const counted = await f.post(
    "/conversations",
    "How many items are waiting on me?",
  );
  assert.deepEqual(counted.body.turns, []);
  const report = (
    await f.call(`/conversations/${counted.body.conversation.id}`)
  ).body as ConversationDetailDto;
  const answer = report.messages.at(-1);
  assert.equal(answer?.author, "nakara");
  assert.equal(
    (answer?.meta as { report?: ReportDto } | null)?.report?.scope,
    "all",
  );

  const other = await f.post("/conversations", "Write a haiku about tides");
  const noted = (await f.call(`/conversations/${other.body.conversation.id}`))
    .body as ConversationDetailDto;
  assert.equal(noted.messages.at(-1)?.author, "nakara");
  assert.equal(
    noted.messages.at(-1)?.body,
    `Who should answer? Mention a factory's Foreman, like @${f.slug} or @docs, or type /report.`,
  );
  assert.equal(f.runs(), before);
});

test("@agent in a Conversation gets a note that agents answer inside a Work Item", async () => {
  const f = twoFactories();
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const agent = [
    ...(f.registry.default.definition?.agents.values() ?? []),
  ].find((a) => a.type !== "FOREMAN")?.name;
  assert.ok(agent);
  const note = `Agents answer inside a Work Item, so @${agent} won't here. Mention a factory's Foreman, or make this a Work Item.`;
  // At Home, an agent alone gets only the note.
  const home = await f.post("/conversations", `@${agent} fix the import`);
  assert.deepEqual(home.body.turns, []);
  const homeDetail = (
    await f.call(`/conversations/${home.body.conversation.id}`)
  ).body as ConversationDetailDto;
  assert.deepEqual(
    homeDetail.messages.map((m) => [m.author, m.body]),
    [
      ["operator", `@${agent} fix the import`],
      ["nakara", note],
    ],
  );
  // In a factory's Conversation, its Foreman still answers.
  const there = await f.post(`/f/${f.slug}/conversations`, `@${agent} fix it`);
  assert.equal(there.body.turns.length, 1);
  const detail = (await f.call(`/conversations/${there.body.conversation.id}`))
    .body as ConversationDetailDto;
  assert.equal(detail.messages.at(-1)?.body, note);
});

test("unknown factories and Conversations are 404, and an empty message is refused", async () => {
  const f = fixture();
  assert.equal((await f.call("/f/nope/conversations")).status, 404);
  assert.equal((await f.post("/f/nope/conversations", "Hi")).status, 404);
  assert.equal((await f.call("/conversations/999")).status, 404);
  assert.equal((await f.post("/conversations/999/messages", "Hi")).status, 404);
  assert.equal((await f.call("/conversations/abc")).status, 400);
  assert.equal((await f.post(`/f/${f.slug}/conversations`, "  ")).status, 400);
  assert.equal((await f.post(`/f/${f.slug}/conversations`, 42)).status, 400);
});

test("the message stream sends each new message once, resuming after Last-Event-ID", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "Hi");
  const id = started.body.conversation.id;
  const read = async (headers: Record<string, string> = {}) => {
    const response = await f.app.request(
      `/api/conversations/${id}/events`,
      { headers },
      bindings(),
    );
    assert.match(response.headers.get("content-type") ?? "", /event-stream/);
    const reader = response.body?.getReader();
    assert.ok(reader);
    return {
      async until(text: string) {
        let seen = "";
        while (!seen.includes(text))
          seen += new TextDecoder().decode((await reader.read()).value);
        return seen;
      },
      close: () => reader.cancel(),
    };
  };
  const stream = await read();
  const first = await stream.until('"body":"Hi"');
  assert.match(first, /event: conversation_message/);
  assert.match(first, new RegExp(`id: ${started.body.message.id}`));
  const reply = f.store.repos.conversations.addMessage(id, {
    author: "foreman",
    factoryId: f.store.repos.factories.defaultFactory().id,
    runId: started.body.turns[0],
    body: "All quiet.",
  });
  const next = await stream.until('"body":"All quiet."');
  const message = JSON.parse(
    next
      .split("\n")
      .find((l) => l.startsWith("data: ") && l.includes("All quiet"))
      ?.slice(6) ?? "{}",
  ) as ConversationMessageDto;
  assert.equal(message.factory, f.slug);
  assert.doesNotMatch(next, /"body":"Hi"/);
  await stream.close();

  const resumed = await read({
    "last-event-id": String(started.body.message.id),
  });
  const again = await resumed.until('"body":"All quiet."');
  assert.doesNotMatch(again, /"body":"Hi"/);
  assert.match(again, new RegExp(`id: ${reply.id}`));
  await resumed.close();
});

test("the stream sends what the Foreman is writing as conversation_delta, the text so far first", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "Hi");
  const id = started.body.conversation.id;
  const turnId = started.body.turns[0] as number;
  const live = f.registry.conversationLive;
  live.begin(id, turnId);
  live.text(turnId, "Two ");
  const response = await f.app.request(
    `/api/conversations/${id}/events`,
    {},
    bindings(),
  );
  const reader = response.body?.getReader();
  assert.ok(reader);
  let seen = "";
  const until = async (text: string) => {
    while (!seen.includes(text))
      seen += new TextDecoder().decode((await reader.read()).value);
  };
  const deltas = () =>
    seen
      .split("\n\n")
      .filter((e) => e.includes("event: conversation_delta"))
      .map((e) =>
        JSON.parse(
          e
            .split("\n")
            .find((l) => l.startsWith("data: "))
            ?.slice(6) ?? "{}",
        ),
      );
  // Opened mid-answer: the text so far comes at once.
  await until('"text":"Two "');
  assert.deepEqual(deltas()[0], {
    conversationId: id,
    turnId,
    text: "Two ",
    tools: [],
  });
  live.tool(turnId, "Read");
  live.text(turnId, "pull requests.");
  await until('"text":"Two pull requests."');
  assert.deepEqual(deltas().at(-1), {
    conversationId: id,
    turnId,
    text: "Two pull requests.",
    tools: ["Read"],
  });
  live.end(turnId);
  await reader.cancel();
});

test("Stop in a Conversation ends its answering turn, and is refused when none answers", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "Status?");
  const id = started.body.conversation.id;
  const turnId = started.body.turns[0] as number;
  const stopped = await f.call(`/conversations/${id}/stop`, { method: "POST" });
  assert.equal(stopped.status, 202);
  assert.deepEqual(stopped.body, { turns: [turnId] });
  assert.equal(
    f.store.repos.runs.conversationTurn(turnId)?.status,
    "cancelled",
  );
  const again = await f.call(`/conversations/${id}/stop`, { method: "POST" });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, "policy");
  assert.equal(
    (await f.call("/conversations/999/stop", { method: "POST" })).status,
    404,
  );
});

test("/report posts a report card and never starts a Run, in a factory, in a reply and at Home", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const runs = () =>
    (
      f.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as {
        n: number;
      }
    ).n;
  const before = runs();

  // In a factory's composer, /report is a post of its own.
  const started = await f.post(`/f/${f.slug}/conversations`, " /report ");
  assert.equal(started.status, 201);
  assert.deepEqual(started.body.turns, []);
  const id = started.body.conversation.id;
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.equal(detail.conversation.title, "Report");
  assert.deepEqual(
    detail.messages.map((m) => [m.author, m.body]),
    [
      ["operator", "/report"],
      ["nakara", "Report"],
    ],
  );
  const card = (detail.messages[1]?.meta as { report: ReportDto } | undefined)
    ?.report as ReportDto;
  assert.equal(card.scope, "factory");
  assert.equal(card.factory, f.slug);
  assert.deepEqual(
    card.stats,
    readReport(
      f.store,
      { factoryId: f.registry.default.record?.id },
      new Date(card.at),
    ).stats,
  );
  const feed = (await f.call(`/f/${f.slug}/conversations`)).body
    .conversations as ConversationSummaryDto[];
  assert.deepEqual(feed.find((c) => c.id === id)?.report, card);

  // In a reply, it adds a card to that Conversation and asks no Foreman.
  const talk = await f.post(`/f/${f.slug}/conversations`, "What is open?");
  const asked = runs();
  const reply = await f.call(
    `/conversations/${talk.body.conversation.id}/messages`,
    { method: "POST", body: JSON.stringify({ message: "/report" }) },
  );
  assert.equal(reply.status, 201);
  assert.deepEqual(reply.body.turns, []);
  assert.equal(runs(), asked);
  const replied = (await f.call(`/conversations/${talk.body.conversation.id}`))
    .body as ConversationDetailDto;
  assert.equal(
    (replied.messages.at(-1)?.meta as { report?: ReportDto } | undefined)
      ?.report?.scope,
    "factory",
  );
  // A Conversation that did not start with /report is no report post.
  assert.equal(
    (
      (await f.call(`/f/${f.slug}/conversations`)).body
        .conversations as ConversationSummaryDto[]
    ).find((c) => c.id === talk.body.conversation.id)?.report,
    null,
  );

  // At Home, it reports every factory.
  const home = await f.post("/conversations", "/report");
  const homeCard = (
    (await f.call(`/conversations/${home.body.conversation.id}`)).body
      .messages[1].meta as { report: ReportDto }
  ).report;
  assert.equal(homeCard.scope, "all");
  assert.equal(runs(), before + 1);
});

test("/inbox, /prs and /status #id answer from data as Nakara, in a factory, in a reply and at Home, and never start a Run (#181)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const runs = () =>
    (
      f.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as {
        n: number;
      }
    ).n;
  const item = f.store.createItem({
    title: "Add login",
    request: "r",
    source: "manual",
  });
  f.store.addApproval(item.id, "spec", "Approve the login spec?", null);

  const started = await f.post(`/f/${f.slug}/conversations`, "/inbox");
  assert.equal(started.status, 201);
  assert.deepEqual(started.body.turns, []);
  const id = started.body.conversation.id;
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.equal(detail.conversation.title, "Inbox");
  const [asked, answer] = detail.messages;
  assert.deepEqual([asked?.author, asked?.body], ["operator", "/inbox"]);
  assert.equal(answer?.author, "nakara");
  assert.deepEqual(answer?.meta, { command: "inbox" });
  // Links stay inside Nakara.
  assert.match(
    String(answer?.body),
    new RegExp(`\\[#${item.id} Add login\\]\\(/items/${item.id}\\)`),
  );

  // In a reply, it answers there and asks no Foreman.
  const talk = await f.post(`/f/${f.slug}/conversations`, "What is open?");
  const before = runs();
  const reply = await f.call(
    `/conversations/${talk.body.conversation.id}/messages`,
    {
      method: "POST",
      body: JSON.stringify({ message: `/status #${item.id}` }),
    },
  );
  assert.equal(reply.status, 201);
  assert.deepEqual(reply.body.turns, []);
  assert.equal(runs(), before);
  const replied = (await f.call(`/conversations/${talk.body.conversation.id}`))
    .body as ConversationDetailDto;
  assert.match(
    String(replied.messages.at(-1)?.body),
    /Approve the login spec\?/,
  );

  // At Home too.
  const home = await f.post("/conversations", "/prs");
  assert.deepEqual(home.body.turns, []);
  const homeDetail = (
    await f.call(`/conversations/${home.body.conversation.id}`)
  ).body as ConversationDetailDto;
  assert.deepEqual(homeDetail.messages[1]?.meta, { command: "prs" });
  assert.equal(runs(), before);
});

test("/approve #id in a composer approves through the Inbox's path, as Nakara, with no Run (#181)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const item = f.store.createItem({
    title: "Add login",
    request: "r",
    source: "manual",
  });
  const spec = f.store.addApproval(item.id, "spec", "Approve?", null);
  const runs = () =>
    (
      f.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as {
        n: number;
      }
    ).n;
  const before = runs();
  const started = await f.post(
    `/f/${f.slug}/conversations`,
    `/approve #${item.id}`,
  );
  assert.deepEqual(started.body.turns, []);
  assert.equal(f.store.approval(spec)?.status, "approved");
  const detail = (
    await f.call(`/conversations/${started.body.conversation.id}`)
  ).body as ConversationDetailDto;
  assert.equal(detail.conversation.title, "Approve");
  assert.match(
    String(detail.messages[1]?.body),
    /^Approved the spec of \[#\d+ Add login\]\(\/items\/\d+\)\./,
  );
  assert.equal(runs(), before);
});

test("making a Work Item from a Conversation creates exactly one, linked both ways, and says so", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const started = await f.post(`/f/${f.slug}/conversations`, "Imports fail");
  const id = started.body.conversation.id;
  const before = f.store.repos.items.items().length;

  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      title: "Retry failed imports",
      request: "Imports that fail are dropped; retry them twice.",
      repo: null,
      spec: false,
    }),
  });
  assert.equal(made.status, 201);
  const itemId = made.body.item.id as number;
  assert.equal(f.store.repos.items.items().length, before + 1);
  const item = f.store.repos.items.item(itemId);
  assert.equal(item?.source, "conversation");
  assert.equal(item?.title, "Retry failed imports");
  // Its request says where it came from, with a link back.
  assert.match(
    item?.request ?? "",
    /^Imports that fail are dropped; retry them twice\./,
  );
  assert.match(
    item?.request ?? "",
    new RegExp(`\\(/f/${f.slug}/threads\\?conversation=${id}\\)`),
  );

  // The Work Item names its Conversation; the Conversation lists its Work Items.
  const page = await f.call(`/items/${itemId}`);
  assert.deepEqual(page.body.fromConversation, {
    id,
    title: "Imports fail",
    factory: f.slug,
  });
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.deepEqual(
    detail.workItems.map(({ id, title }) => ({ id, title })),
    [{ id: itemId, title: "Retry failed imports" }],
  );
  const line = detail.messages.at(-1);
  assert.equal(line?.author, "nakara");
  assert.equal(line?.body, `Created #${itemId} Retry failed imports`);
  assert.deepEqual(line?.meta, { workItem: itemId });
  const feed = (await f.call(`/f/${f.slug}/conversations`)).body
    .conversations as ConversationSummaryDto[];
  assert.deepEqual(feed[0]?.workItems, [itemId]);
});

test("the feed says an offer waits until a Work Item is made after it (#183)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const factory = f.store.repos.factories.defaultFactory();
  const started = await f.post(`/f/${f.slug}/conversations`, "Imports fail");
  const id = started.body.conversation.id;
  const feed = async () =>
    (
      (await f.call(`/f/${f.slug}/conversations`)).body
        .conversations as ConversationSummaryDto[]
    ).find((c) => c.id === id);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const answer = (meta: unknown) =>
    f.store.repos.conversations.addMessage(id, {
      author: "foreman",
      factoryId: factory.id,
      runId: started.body.turns[0],
      body: "An answer.",
      meta,
    });

  // An answer without an offer waits for nothing.
  answer({ costUsd: 0.1 });
  assert.equal((await feed())?.offerWaiting, false);
  // An offer waits.
  await tick();
  answer({ offer: { title: "Retry failed imports", summary: "Retry twice." } });
  assert.equal((await feed())?.offerWaiting, true);
  // A Work Item made after it answers it.
  await tick();
  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      title: "Retry failed imports",
      request: "Retry them twice.",
      repo: null,
      spec: false,
    }),
  });
  assert.equal(made.status, 201);
  assert.equal((await feed())?.offerWaiting, false);
  // A newer offer waits again.
  await tick();
  answer({ offer: { title: "Alert on failures", summary: "Page someone." } });
  assert.equal((await feed())?.offerWaiting, true);
});

test("Archive and Unarchive move a Conversation between the feed and the Archived list; ⌘K finds both (#183)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "Release plan");
  const id = started.body.conversation.id as number;
  const home = await f.post("/conversations", "Release notes for Home");
  const homeId = home.body.conversation.id as number;
  const feed = async (query = "") =>
    (
      (await f.call(`/f/${f.slug}/conversations${query}`)).body
        .conversations as ConversationSummaryDto[]
    ).map((c) => c.id);

  const archived = await f.call(`/conversations/${id}/archive`, {
    method: "POST",
  });
  assert.equal(archived.status, 200);
  assert.ok(archived.body.conversation.archivedAt);
  assert.deepEqual(await feed(), []);
  assert.deepEqual(await feed("?archived=1"), [id]);
  assert.equal(
    (await f.call(`/conversations/${id}`)).body.conversation.archivedAt,
    archived.body.conversation.archivedAt,
  );
  assert.equal(
    (await f.call(`/f/${f.slug}/conversations?archived=yes`)).status,
    400,
  );

  // Home has its own Archived list.
  await f.call(`/conversations/${homeId}/archive`, { method: "POST" });
  const homeArchived = (await f.call("/conversations?home=1&archived=1")).body
    .conversations as ConversationSummaryDto[];
  assert.deepEqual(
    homeArchived.map((c) => c.id),
    [homeId],
  );

  // ⌘K: titles in every factory and Home, archived ones included.
  const search = await f.call("/conversations/search?q=release");
  assert.deepEqual(search.body.conversations, [
    {
      id: homeId,
      factory: null,
      title: "Release notes for Home",
      archived: true,
    },
    { id, factory: f.slug, title: "Release plan", archived: true },
  ]);
  assert.deepEqual(
    (await f.call("/conversations/search?q=r")).body.conversations,
    [],
  );

  const back = await f.call(`/conversations/${id}/unarchive`, {
    method: "POST",
  });
  assert.equal(back.body.conversation.archivedAt, null);
  assert.deepEqual(await feed(), [id]);
  for (const action of ["archive", "unarchive"])
    assert.equal(
      (await f.call(`/conversations/9999/${action}`, { method: "POST" }))
        .status,
      404,
    );
});

test("read marks: the feed counts what is new, /unread sums it per factory and Home, and a read mark clears it (#183)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const factory = f.store.repos.factories.defaultFactory();
  const started = await f.post(`/f/${f.slug}/conversations`, "What is open?");
  const id = started.body.conversation.id as number;
  const answer = f.store.repos.conversations.addMessage(id, {
    author: "foreman",
    factoryId: factory.id,
    runId: started.body.turns[0],
    body: "Two items.",
  });
  const row = async () =>
    (
      (await f.call(`/f/${f.slug}/conversations`)).body
        .conversations as ConversationSummaryDto[]
    ).find((c) => c.id === id);
  assert.equal((await row())?.unread, 1);
  assert.deepEqual((await f.call("/conversations/unread")).body, {
    factories: { [f.slug]: 1 },
    home: 0,
  });
  const detail = (await f.call(`/conversations/${id}`))
    .body as ConversationDetailDto;
  assert.equal(detail.conversation.readMessageId, started.body.message.id);

  const read = await f.call(`/conversations/${id}/read`, {
    method: "POST",
    body: JSON.stringify({ messageId: answer.id }),
  });
  assert.equal(read.status, 200);
  assert.equal(read.body.conversation.readMessageId, answer.id);
  assert.equal((await row())?.unread, 0);
  assert.deepEqual((await f.call("/conversations/unread")).body, {
    factories: {},
    home: 0,
  });
  assert.equal(
    (
      await f.call(`/conversations/${id}/read`, {
        method: "POST",
        body: JSON.stringify({ messageId: "x" }),
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.call("/conversations/9999/read", {
        method: "POST",
        body: JSON.stringify({ messageId: 1 }),
      })
    ).status,
    404,
  );
});

test("a Work Item the factory would refuse is not made, and nothing is left behind", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const started = await f.post(`/f/${f.slug}/conversations`, "Imports fail");
  const id = started.body.conversation.id;
  const messages = () => f.store.repos.conversations.messages(id).length;
  const sent = messages();
  const before = f.store.repos.items.items().length;
  const make = (body: unknown, conversation = id) =>
    f.call(`/conversations/${conversation}/work-items`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  const base = { title: "T", request: "R", repo: null, spec: false };
  const elsewhere = await make({ ...base, repo: "other/repo" });
  assert.equal(elsewhere.status, 409);
  assert.match(
    elsewhere.body.error.message,
    /not a repository of this factory/,
  );
  assert.equal((await make({ ...base, title: "" })).status, 400);
  assert.equal((await make(base, 999)).status, 404);
  // At Home it is made in the factory of a Foreman that answered there,
  // named by the draft; another factory, or none, is refused.
  const home = await f.post("/conversations", "Across factories");
  const homeId = home.body.conversation.id;
  assert.equal((await make(base, homeId)).status, 409);
  assert.equal((await make({ ...base, factory: f.slug }, homeId)).status, 409);
  assert.equal(f.store.repos.items.items().length, before);
  assert.equal(messages(), sent);
});

test("a Work Item made from a Home answer goes to the answering Foreman's factory", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const main = f.store.repos.factories.defaultFactory().id;
  const home = await f.post("/conversations", `@${f.slug} imports fail`);
  const id = home.body.conversation.id;
  assert.equal(home.body.turns.length, 1);
  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      title: "Retry imports",
      request: "Retry them.",
      repo: null,
      spec: false,
      factory: f.slug,
    }),
  });
  assert.equal(made.status, 201);
  const item = f.store.repos.items.item(made.body.item.id);
  assert.equal(item?.factory_id, main);
  assert.equal(item?.conversation_id, id);
  // Its request links back to Home's Conversation.
  assert.match(
    item?.request ?? "",
    new RegExp(`\\(/home\\?conversation=${id}\\)`),
  );
  const page = await f.call(`/items/${item?.id}`);
  assert.deepEqual(page.body.fromConversation, {
    id,
    title: `@${f.slug} imports fail`,
    factory: null,
  });
});

/** Two factories with loaded definitions: the default one and "docs". */
async function withDocsFactory(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "nakara-linked-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  cpSync("factory", join(dir, "docs-factory"), { recursive: true });
  // Its own repository: a repository belongs to at most one factory.
  const yaml = join(dir, "docs-factory", "factory.yaml");
  writeFileSync(
    yaml,
    readFileSync(yaml, "utf8").replace(
      /repositories:\n(?: {2}- .*\n(?: {4}.*\n)*)+/,
      "repositories:\n  - owner: acme\n    name: docs\n",
    ),
  );
  const f = fixture(undefined, (store) => {
    store.repos.factories.createFactory({
      ...stubFactorySeed(),
      slug: "docs",
      name: "Docs",
      definition_dir: join(dir, "docs-factory"),
    });
  });
  f.registry.holdReason = () => null;
  for (const factory of f.registry.factories)
    assert.ok((await factory.reloadDefinition()).ok);
  return f;
}

test("Create both makes linked Work Items in order, each in its own factory, the second waiting for the first; each page shows the other (#148)", async (t) => {
  const f = await withDocsFactory(t);
  const docs = f.store.repos.factories.factory("docs");
  const started = await f.post(`/f/${f.slug}/conversations`, "Balances");
  const id = started.body.conversation.id;
  const before = f.store.repos.items.items().length;
  const make = (linked: unknown[]) =>
    f.call(`/conversations/${id}/work-items`, {
      method: "POST",
      body: JSON.stringify({
        title: "Balances API",
        request: "Expose balances.",
        repo: null,
        spec: false,
        linked,
      }),
    });
  const page = {
    title: "Document balances",
    request: "Write it up.",
    repo: null,
    spec: false,
  };

  // An unknown factory, or a repository not its own, makes neither.
  assert.equal((await make([{ ...page, factory: "nope" }])).status, 409);
  assert.equal(
    (await make([{ ...page, factory: "docs", repo: "other/repo" }])).status,
    409,
  );
  assert.equal(f.store.repos.items.items().length, before);

  const made = await make([{ ...page, factory: "docs" }]);
  assert.equal(made.status, 201);
  const [first, second] = made.body.items as { id: number; title: string }[];
  assert.deepEqual(made.body.item, first);
  const api = f.store.repos.items.item(first?.id ?? 0);
  const doc = f.store.repos.items.item(second?.id ?? 0);
  const waitsFor = (itemId: number | undefined) =>
    f.store.repos.items.links(itemId ?? 0).waitsFor.map((l) => l.id);
  assert.deepEqual(waitsFor(api?.id), []);
  assert.equal(doc?.factory_id, docs?.id);
  assert.deepEqual(waitsFor(doc?.id), [api?.id]);
  assert.equal(doc?.status, "waiting_human");
  assert.equal(doc?.conversation_id, id);

  // Each page shows the other.
  const apiPage = (await f.call(`/items/${api?.id}`)).body;
  const docPage = (await f.call(`/items/${doc?.id}`)).body;
  assert.deepEqual(docPage.links.waitsFor, [
    {
      id: api?.id,
      title: "Balances API",
      factory: f.slug,
      stage: "intake",
      merged: false,
    },
  ]);
  assert.deepEqual(
    apiPage.links.waitedBy.map((l: { id: number; factory: string }) => [
      l.id,
      l.factory,
    ]),
    [[doc?.id, "docs"]],
  );
  const line = f.store.repos.conversations.messages(id).at(-1);
  assert.equal(
    line?.body,
    `Created #${api?.id} Balances API, and #${doc?.id} Document balances, which waits for it`,
  );

  // A linked offer may put the first in another factory, as it names it.
  const other = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      ...page,
      title: "Docs schema",
      factory: "docs",
      linked: [{ ...page, title: "Use the schema" }],
    }),
  });
  assert.equal(other.status, 201);
  const [schema, use] = other.body.items as { id: number }[];
  assert.equal(f.store.repos.items.item(schema?.id ?? 0)?.factory_id, docs?.id);
  assert.deepEqual(waitsFor(use?.id), [schema?.id]);

  // The feed shows what it waits for; it needs no one yet.
  const feed = (await f.call("/f/docs/items")).body.items as {
    id: number;
    waitsFor: unknown;
    needsYou: { kind: string };
  }[];
  const posted = feed.find((i) => i.id === doc?.id);
  assert.deepEqual(posted?.waitsFor, [
    { id: api?.id, factory: f.slug, closed: false },
  ]);
  assert.equal(posted?.needsYou.kind, "none");
  // Closed without a merge: the Inbox asks the Operator.
  f.store.updateItem(api?.id ?? 0, { stage: "cancelled", status: "done" });
  const inbox = (await f.call("/inbox")).body.entries as {
    itemId: number;
    label: string;
    summary: string;
  }[];
  const entry = inbox.find((e) => e.itemId === doc?.id);
  assert.equal(entry?.label, "Linked Work Item closed");
  assert.match(
    entry?.summary ?? "",
    new RegExp(`waits for ${f.slug} #${api?.id} .*closed without merging`),
  );

  // Going on without it unlinks, and tells its Foreman.
  const without = await f.call(`/items/${doc?.id}/waits-for/${api?.id}`, {
    method: "DELETE",
  });
  assert.equal(without.status, 200);
  assert.deepEqual(waitsFor(doc?.id), []);
  assert.ok(
    f.store.pendingEvents(doc?.id ?? 0).some((e) => e.kind === "human_message"),
  );
});

test("a diamond across two factories gets its links and one link group; another offer gets its own, and an invalid one makes nothing (#46)", async (t) => {
  const f = await withDocsFactory(t);
  const id = (await f.post(`/f/${f.slug}/conversations`, "Ledger")).body
    .conversation.id;
  const entry = (title: string, more: object = {}) => ({
    title,
    request: `Do ${title}.`,
    repo: null,
    spec: false,
    ...more,
  });
  const make = (linked: unknown[]) =>
    f.call(`/conversations/${id}/work-items`, {
      method: "POST",
      body: JSON.stringify({ ...entry("Schema"), linked }),
    });
  const items = f.store.repos.items;
  const links = (itemId: number) =>
    items.links(itemId).waitsFor.map((l) => l.id);

  const before = items.items().length;
  for (const waitsFor of [[2], [3], [0], [1.5], ["1"], [1, 1], 1, null])
    assert.equal(
      (await make([entry("API", { waitsFor })])).status,
      400,
      JSON.stringify(waitsFor),
    );
  assert.equal(
    (await make(Array.from({ length: 8 }, () => entry("Part")))).status,
    400,
  );
  assert.equal(items.items().length, before);

  const made = await make([
    entry("API", { waitsFor: [1] }),
    entry("Docs", { waitsFor: [1], factory: "docs" }),
    entry("Page", { waitsFor: [2, 3] }),
    entry("Notes", { waitsFor: [] }),
  ]);
  assert.equal(made.status, 201);
  const [a = 0, b = 0, c = 0, d = 0, e = 0] = (
    made.body.items as { id: number }[]
  ).map((m) => m.id);
  assert.deepEqual([a, b, c, d, e].map(links), [[], [a], [a], [b, c], []]);
  assert.deepEqual(
    [a, b, c, d, e].map((n) => items.item(n)?.link_group),
    [a, a, a, a, a],
  );
  assert.deepEqual(
    [a, b, c, d, e].map((n) => items.item(n)?.status),
    ["active", "waiting_human", "waiting_human", "waiting_human", "active"],
  );
  assert.equal(
    items.item(c)?.factory_id,
    f.store.repos.factories.factory("docs")?.id,
  );
  assert.equal(
    f.store.repos.conversations.messages(id).at(-1)?.body,
    `Created #${a} Schema, and #${b} API, which waits for it, and #${c} Docs, which waits for #${a}, and #${d} Page, which waits for #${b} and #${c}, and #${e} Notes, which starts at once`,
  );

  const again = (await make([entry("API")])).body.items as { id: number }[];
  assert.deepEqual(
    again.map((m) => items.item(m.id)?.link_group),
    [again[0]?.id, again[0]?.id],
  );
  // A Work Item made alone is in no group.
  const alone = (await make([])).body.item as { id: number };
  assert.equal(items.item(alone.id)?.link_group, null);
});

test("Go on without it removes only the one named; the item stays held until nothing is left, and the question is answered when no closed one is (#46)", async () => {
  const f = fixture();
  const items = f.store.repos.items;
  const make = (title: string, waitsFor: number[] = []) =>
    f.store.createItem({ title, request: title, source: "manual", waitsFor })
      .id;
  const [a, b, c] = [make("A"), make("B"), make("C")];
  const d = make("D", [a, b, c]);
  for (const id of [a, b])
    f.store.updateItem(id, { stage: "cancelled", status: "done" });
  f.store.addApproval(d, "question", "Go on without A and B?", null);
  const question = () => f.store.approvals(d)[0];
  const drop = (other: number | string, id: number | string = d) =>
    f.call(`/items/${id}/waits-for/${other}`, { method: "DELETE" });
  const left = () => items.links(d).waitsFor.map((l) => l.id);
  const events = () => f.store.events(d).map((e) => JSON.parse(e.payload));

  for (const bad of ["7x", "-1", "1.5", "99999999999999999999", "x", "%20"])
    assert.equal((await drop(bad)).status, 400, bad);
  assert.equal((await drop(a, "1.5")).status, 400);
  assert.equal((await drop(a, 0)).status, 400);
  assert.equal((await drop(a, 9_999)).status, 404);
  // None of them, nor one it does not wait for, changes anything.
  assert.equal((await drop(0)).status, 409);
  assert.equal((await drop(9_999)).status, 409);
  assert.equal((await drop(d)).status, 409);
  assert.deepEqual(left(), [a, b, c]);
  assert.deepEqual(events(), []);

  assert.deepEqual((await drop(a)).body, { item: { id: d }, released: false });
  assert.deepEqual(left(), [b, c]);
  assert.equal((await drop(a)).status, 409);
  assert.equal(question()?.status, "pending");
  assert.match(
    events()[0].message,
    new RegExp(`without ${f.slug} #${a} \\(A\\)`),
  );
  assert.match(
    events()[0].message,
    new RegExp(`waits for ${f.slug} #${b} \\(closed.*\\), ${f.slug} #${c}, `),
  );
  assert.deepEqual([...items.heldItems().runs], [d]);
  assert.deepEqual([...items.heldItems().turns], []);

  assert.equal((await drop(b)).status, 200);
  assert.deepEqual(left(), [c]);
  assert.equal(question()?.status, "answered");
  assert.equal(
    question()?.answer,
    `Go on without ${f.slug} #${a}, ${f.slug} #${b}`,
  );
  // Only an open one is left: not even its Foreman starts.
  assert.deepEqual([...items.heldItems().turns], [d]);
  assert.equal(items.item(d)?.status, "waiting_human");

  assert.deepEqual((await drop(c)).body, { item: { id: d }, released: true });
  assert.deepEqual([...items.heldItems().runs], []);
  assert.equal(items.item(d)?.status, "active");
  assert.equal((await drop(c)).status, 409);
  assert.equal(events().length, 3);

  // A closed Work Item goes on without nothing.
  const e = make("E", [c]);
  f.store.updateItem(e, { stage: "cancelled", status: "done" });
  assert.equal((await drop(c, e)).status, 409);
  assert.deepEqual(
    items.links(e).waitsFor.map((l) => l.id),
    [c],
  );
});

/** D waits for A, B and C; each step is a moment later, as Foreman Turns are. */
function waitingForThree(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = fixture();
  const make = (title: string, waitsFor: number[] = []) =>
    f.store.createItem({ title, request: title, source: "manual", waitsFor })
      .id;
  const [a, b, c] = [make("A"), make("B"), make("C")];
  const d = make("D", [a, b, c]);
  const label = (id: number) => `${f.slug} #${id}`;
  const close = (id: number) => {
    t.mock.timers.tick(1000);
    f.store.updateItem(id, { stage: "cancelled", status: "done" });
    deliverLinks(f.store);
  };
  /** A Foreman Turn: it handles the pending Events and asks. */
  const turn = (...questions: string[]) => {
    const handled = f.store.pendingEvents(d).map((e) => e.id);
    assert.ok(handled.length);
    t.mock.timers.tick(1000);
    const ids = questions.map((q) =>
      f.store.addApproval(d, "question", q, null),
    );
    t.mock.timers.tick(1000);
    f.store.markEventsProcessed(handled);
    return ids;
  };
  const say = (message: string) => {
    t.mock.timers.tick(1000);
    f.store.addEvent(d, "human_message", { message });
  };
  const drop = async (other: number) => {
    t.mock.timers.tick(1000);
    const path = `/items/${d}/waits-for/${other}`;
    assert.equal((await f.call(path, { method: "DELETE" })).status, 200);
  };
  const answers = () => f.store.approvals(d).map((q) => q.answer);
  const needsYou = async () =>
    (
      (await f.call(`/f/${f.slug}/items`)).body.items as {
        id: number;
        needsYou: { kind: string };
      }[]
    ).find((i) => i.id === d)?.needsYou.kind;
  return { f, a, b, c, d, label, close, turn, say, drop, answers, needsYou };
}

test("two dependencies that close at different times give two questions; both are answered with the last closed one, and nothing needs the Operator (#46)", async (t) => {
  const w = waitingForThree(t);
  w.f.store.updateItem(w.c, { stage: "complete", pr_merged: 1 });
  w.close(w.a);
  w.turn("Go on without it?");
  w.close(w.b);
  w.turn("This one closed too. Go on?");

  await w.drop(w.a);
  assert.deepEqual(w.answers(), [null, null]);
  // "Linked Work Item closed": one is left to decide on.
  assert.equal(await w.needsYou(), "failed");
  // The Operator's choice woke the Foreman, which asks about the one left.
  w.turn("And the other one?");

  await w.drop(w.b);
  const both = `Go on without ${w.label(w.a)}, ${w.label(w.b)}`;
  // The last was asked after A was dropped, so its answer covers B only.
  assert.deepEqual(w.answers(), [both, both, `Go on without ${w.label(w.b)}`]);
  assert.ok(w.f.store.approvals(w.d).every((q) => q.status === "answered"));
  assert.equal(await w.needsYou(), "none");
  assert.equal(w.f.store.item(w.d)?.status, "active");
});

test("with a third dependency open, both questions are answered and the item stays held; one that closes later is asked about anew (#46)", async (t) => {
  const w = waitingForThree(t);
  const held = () => [...w.f.store.repos.items.heldItems().turns];
  w.close(w.a);
  w.turn("Go on without the first?");
  w.close(w.b);
  w.turn("Go on without the second?");
  await w.drop(w.b);
  assert.deepEqual(w.answers(), [null, null]);
  await w.drop(w.a);
  const both = `Go on without ${w.label(w.b)}, ${w.label(w.a)}`;
  assert.deepEqual(w.answers(), [both, both]);
  assert.equal(await w.needsYou(), "none");
  assert.deepEqual(held(), [w.d]);
  assert.equal(w.f.store.item(w.d)?.status, "waiting_human");

  w.close(w.c);
  w.turn("Go on without the third?");
  assert.equal(await w.needsYou(), "failed");
  await w.drop(w.c);
  assert.deepEqual(w.answers(), [both, both, `Go on without ${w.label(w.c)}`]);
  assert.equal(await w.needsYou(), "none");
  assert.deepEqual(held(), []);
});

test("Go on without it leaves a question about something else pending, and answers one that names the closed dependency (#46)", async (t) => {
  const w = waitingForThree(t);
  w.close(w.a);
  w.turn("Go on without it?");
  // Messages wake the Foreman while the closed one holds the item.
  w.say("Store it in a database.");
  w.turn(
    "Postgres or SQLite?",
    `Like ${w.label(w.a)}0, or my-${w.label(w.a)}?`,
  );
  w.say("Just go on.");
  w.turn(`Press Go on without it for ${w.label(w.a)}.`);

  await w.drop(w.a);
  const answer = `Go on without ${w.label(w.a)}`;
  assert.deepEqual(w.answers(), [answer, null, null, answer]);
  assert.deepEqual(
    w.f.store.approvals(w.d).map((q) => q.status),
    ["answered", "pending", "pending", "answered"],
  );
  assert.equal(await w.needsYou(), "question");
});

test("the Inbox and the feed name each Work Item that closed, and count only those not merged (#46)", async () => {
  const f = fixture();
  const make = (title: string, waitsFor: number[] = []) =>
    f.store.createItem({ title, request: title, source: "manual", waitsFor })
      .id;
  const [a, b, c] = [make("A"), make("B"), make("C")];
  const d = make("D", [a, b, c]);
  f.store.updateItem(a, { pr_merged: 1 });
  const status = async () => (await f.call(`/items/${d}`)).body.status.label;
  assert.equal(await status(), `Waits for ${f.slug} #${b} and 1 more`);
  for (const id of [b, c])
    f.store.updateItem(id, { stage: "cancelled", status: "done" });
  assert.equal(await status(), "Linked Work Item closed");
  const { summary } = (
    (await f.call("/inbox")).body.entries as {
      itemId: number;
      summary: string;
    }[]
  ).find((e) => e.itemId === d) ?? { summary: "" };
  assert.match(
    summary,
    new RegExp(`waits for ${f.slug} #${b} \\(B\\) and ${f.slug} #${c} \\(C\\)`),
  );
});

test("a Conversation Turn opens on the run page, with its prompt and its log, from its own folder only", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-turn-page-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const f = fixture(dataDir);
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "What shipped?");
  const id = started.body.turns[0] as number;
  const factoryId = f.store.repos.factories.defaultFactory().id;
  const { internal } = conversationDirs(
    f.config.workDir,
    started.body.conversation.id,
    factoryId,
  );
  await mkdir(join(internal, "logs"), { recursive: true });
  const log = join(internal, "logs", `run-${id}.jsonl`);
  await writeFile(
    log,
    '{"type":"system","subtype":"init","session_id":"s-1"}\n',
  );
  await writeFile(join(internal, `turn-${id}.system.md`), "# Contract");
  f.store.repos.runs.markRunStarted(id, log);
  f.store.repos.runs.finishRun(id, {
    status: "succeeded",
    result: "Two merged.",
    error: null,
    cost_usd: 0.2,
    num_turns: 1,
    duration_ms: 10,
    session_id: "s-1",
    log_path: log,
  });

  const page = await f.call(`/runs/${id}`);
  assert.equal(page.status, 200);
  assert.equal(page.body.item, null);
  assert.equal(page.body.conversation.title, "What shipped?");
  assert.equal(page.body.systemPrompt, "# Contract");
  assert.equal(page.body.report, "Two merged.");

  const stream = async () => {
    const response = await f.app.request(`/api/runs/${id}/log`, {}, bindings());
    return response.text();
  };
  const text = await stream();
  assert.match(text, /session_id/);
  assert.match(text, /event: end/);

  // A log path outside the Conversation's folder is never served.
  const outside = join(dataDir, "secret.jsonl");
  await writeFile(outside, '{"secret":true}\n');
  f.store.db
    .prepare("UPDATE runs SET log_path = ? WHERE id = ?")
    .run(outside, id);
  const refused = await stream();
  assert.doesNotMatch(refused, /secret/);
  assert.match(refused, /event: end/);
});

test("Stop on the run page cancels a waiting Conversation Turn", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "Status?");
  const id = started.body.turns[0] as number;
  const stopped = await f.call(`/runs/${id}/stop`, { method: "POST" });
  assert.equal(stopped.status, 202);
  assert.equal(f.store.repos.runs.conversationTurn(id)?.status, "cancelled");
  const again = await f.call(`/runs/${id}/stop`, { method: "POST" });
  assert.equal(again.status, 409);
});

test("a Work Item made from a Conversation brings the thread to its Foreman: a decision five messages back is in its first turn (#180)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const started = await f.post(
    `/f/${f.slug}/conversations`,
    "Imports fail at night",
  );
  const id = started.body.conversation.id as number;
  const turn = started.body.turns[0] as number;
  const factoryId = f.store.repos.factories.defaultFactory().id;
  const say = (author: "operator" | "foreman", body: string) =>
    f.store.repos.conversations.addMessage(
      id,
      author === "foreman"
        ? { author, factoryId, runId: turn, body }
        : { author, body },
    );
  say("foreman", "Retry, or alert and stop?");
  say(
    "operator",
    "Decided: retry twice with a 5 minute backoff, then alert #ops.",
  );
  say("foreman", "Noted. Which repository?");
  say("operator", "acme/widgets, the importer.");
  say("foreman", "Shall I offer it as a Work Item?");
  say("operator", "Yes.");

  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      title: "Retry failed imports",
      request: "Retry failed imports.",
      repo: null,
      spec: true,
    }),
  });
  assert.equal(made.status, 201);
  const itemId = made.body.item.id as number;
  const factory = f.registry.default;
  const item = f.store.repos.items.item(itemId);
  const event = f.store.events(itemId).find((e) => e.kind === "work_received");
  assert.ok(item && event && factory.definition);
  const { renderEvent } = await import("../orchestrator/prompts.ts");
  const prompt = renderEvent(event, item, factory.definition);
  assert.match(prompt, /### The Conversation it was made from/);
  assert.match(prompt, /retry twice with a 5 minute backoff, then alert #ops/);
  // Who said what, oldest first.
  assert.ok(
    prompt.indexOf("Retry, or alert and stop?") <
      prompt.indexOf("Decided: retry twice"),
  );
  assert.match(prompt, /\*\*Operator:\*\* Decided: retry twice/);
  // The spec agent's brief carries what was agreed.
  assert.match(prompt, /brief/i);
});

test("a long thread reaches the Foreman cut from its oldest end, and says so (#180)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const started = await f.post(
    `/f/${f.slug}/conversations`,
    "OLDEST-FIRST-MESSAGE",
  );
  const id = started.body.conversation.id as number;
  for (let i = 0; i < 40; i += 1)
    f.store.repos.conversations.addMessage(id, {
      author: "operator",
      body: `${"x".repeat(1000)} message ${i}`,
    });
  f.store.repos.conversations.addMessage(id, {
    author: "operator",
    body: "NEWEST-DECISION",
  });
  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({ title: "T", request: "R", repo: null, spec: false }),
  });
  const itemId = made.body.item.id as number;
  const item = f.store.repos.items.item(itemId);
  const event = f.store.events(itemId).find((e) => e.kind === "work_received");
  assert.ok(item && event && f.registry.default.definition);
  const { renderEvent } = await import("../orchestrator/prompts.ts");
  const prompt = renderEvent(event, item, f.registry.default.definition);
  // The title (the first message) stays in the request's link back; the transcript drops it.
  const thread = prompt.slice(prompt.indexOf("### The Conversation"));
  assert.match(thread, /NEWEST-DECISION/);
  assert.doesNotMatch(thread, /OLDEST-FIRST-MESSAGE/);
  assert.match(prompt, /earlier messages left out/);
  assert.ok(prompt.length < 30_000);
});

test("a Conversation shows each Work Item it made live: stage, status, PR, and what it needs from you, with the approval to act on (#180)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const started = await f.post(`/f/${f.slug}/conversations`, "Imports fail");
  const id = started.body.conversation.id as number;
  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      title: "Retry imports",
      request: "R",
      repo: null,
      spec: true,
    }),
  });
  const itemId = made.body.item.id as number;
  const card = async () =>
    ((await f.call(`/conversations/${id}`)).body as ConversationDetailDto)
      .workItems[0];

  const fresh = await card();
  assert.equal(fresh?.id, itemId);
  assert.equal(fresh?.title, "Retry imports");
  assert.equal(fresh?.factory, f.slug);
  assert.equal(fresh?.stage, "intake");
  assert.equal(fresh?.prUrl, null);
  assert.equal(fresh?.needsYou, null);

  // The Spec waits for approval: the card says so and names the approval.
  const spec = "https://github.com/acme/widgets/pull/9";
  f.store.updateItem(itemId, {
    stage: "planning",
    status: "waiting_human",
    spec_state: "awaiting_approval",
    pr_url: spec,
  });
  const approval = f.store.addApproval(
    itemId,
    "spec",
    "Retry twice, then alert.",
    spec,
  );
  const waiting = await card();
  assert.equal(waiting?.stage, "planning");
  assert.equal(waiting?.status, "waiting_human");
  assert.equal(waiting?.prUrl, spec);
  assert.equal(waiting?.needsYou?.kind, "spec");
  assert.equal(waiting?.needsYou?.approval?.id, approval);
  assert.equal(waiting?.needsYou?.approval?.refUrl, spec);
  assert.equal(waiting?.needsYou?.summary, "Retry twice, then alert.");
});

test("PATCH renames a Conversation: the title is the Operator's from then on (#183)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const started = await f.post(`/f/${f.slug}/conversations`, "halo");
  const id = started.body.conversation.id;
  assert.equal(started.body.conversation.titleSource, "message");
  const patch = (body: unknown, at = id) =>
    f.call(`/conversations/${at}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });

  const renamed = await patch({ title: "  Release plan  " });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.conversation.title, "Release plan");
  assert.equal(renamed.body.conversation.titleSource, "operator");
  const stored = f.store.repos.conversations.conversation(id);
  assert.equal(stored?.title, "Release plan");
  assert.equal(stored?.title_source, "operator");
  // The feed and the thread show it.
  const [summary] = (await f.call(`/f/${f.slug}/conversations`)).body
    .conversations as ConversationSummaryDto[];
  assert.equal(summary?.title, "Release plan");
  assert.equal(summary?.titleSource, "operator");
  // An auto-title that lands later does not replace it.
  assert.equal(f.store.repos.conversations.setTitle(id, "Late", "auto"), false);
  assert.equal(
    f.store.repos.conversations.conversation(id)?.title,
    "Release plan",
  );

  // 120 characters is the stored title's limit.
  assert.equal((await patch({ title: "x".repeat(120) })).status, 200);
  for (const body of [
    { title: "" },
    { title: "   " },
    { title: "x".repeat(121) },
    {},
    { title: 5 },
  ]) {
    const refused = await patch(body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal(refused.body.error.code, "invalid");
  }
  assert.equal(
    f.store.repos.conversations.conversation(id)?.title,
    "x".repeat(120),
  );
  const missing = await patch({ title: "Nope" }, 9999);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "not_found");
});

test("a Conversation Nakara started, or a command started, has a given title (#183)", async () => {
  const f = fixture();
  const report = await f.post(`/f/${f.slug}/conversations`, "/report");
  assert.equal(report.body.conversation.titleSource, "given");
  const inbox = await f.post("/conversations", "/inbox");
  assert.equal(inbox.body.conversation.titleSource, "given");
});

test("the timeline routes page a factory's feed and Home's; a cursor that is not one is refused (#234)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  await f.post(`/f/${f.slug}/conversations`, "In the factory");
  await f.post("/conversations", "At Home");
  const factory = await f.call(`/f/${f.slug}/timeline`);
  assert.equal(factory.status, 200);
  assert.deepEqual(
    factory.body.posts.map((p: Body) => [p.kind, p.conversation?.title]),
    [["conversation", "In the factory"]],
  );
  assert.equal(factory.body.next, null);
  const home = await f.call("/timeline");
  assert.equal(home.status, 200);
  assert.equal(home.body.posts[0].conversation.title, "At Home");
  assert.equal((await f.call(`/f/${f.slug}/timeline?before=x`)).status, 400);
  assert.equal((await f.call("/f/nope/timeline")).status, 404);
});

/** Archived Conversations through the API, with the calls a delete's dialog makes (#237). */
function archives(f: ReturnType<typeof fixture>) {
  const talks = f.store.repos.conversations;
  const archived = (factoryId: number | null, title: string) => {
    const { conversation } = talks.start(factoryId, title);
    talks.archive(conversation.id);
    return conversation.id;
  };
  const preview = (query: string) =>
    f.call(`/conversations/delete-preview?${query}`);
  const send = (path: string, body: unknown) =>
    f.call(path, { method: "POST", body: JSON.stringify(body) });
  /** As it is now, unless `seen` says what the dialog saw. */
  const remove = (
    id: number,
    seen: { lastMessageId?: number; archivedAt?: string } = {},
  ) => {
    const now = talks.conversation(id);
    return send(`/conversations/${id}/delete`, {
      lastMessageId: now?.last_message_id ?? 0,
      archivedAt: now?.archived_at ?? new Date(0).toISOString(),
      ...seen,
    });
  };
  /** What the dialog sends back of what it was shown: of the default factory, or of Home. */
  const removeAll = (
    shown: Pick<DeletePreviewDto, "conversations">,
    scope: unknown = { factory: f.slug },
  ) =>
    send("/conversations/delete-archived", {
      scope,
      conversations: shown.conversations.map(
        ({ id, lastMessageId, archivedAt }) => ({
          id,
          lastMessageId,
          archivedAt,
        }),
      ),
    });
  return { talks, archived, preview, send, remove, removeAll };
}

test("deleting one Conversation: refused until it is archived, then it and its run are gone (#237, V15)", async () => {
  const f = fixture();
  const a = archives(f);
  const factoryId = f.store.repos.factories.defaultFactory().id;
  const { conversation } = a.talks.start(factoryId, "Old plan");
  const id = conversation.id;
  const turn = f.store.repos.runs.createConversationTurn({
    conversation_id: id,
    factory_id: factoryId,
    agent: "foreman",
    harness: "claude",
    model: null,
    input: "",
    session_id: null,
  });
  const early = await a.remove(id);
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, "policy");
  assert.match(early.body.error.message, /Only an archived Conversation/);
  assert.equal((await a.preview(`id=${id}`)).status, 409);

  a.talks.archive(id);
  const busy = await a.preview(`id=${id}`);
  assert.equal(busy.body.conversations[0].busy, true);
  assert.match(
    busy.body.conversations[0].refusal,
    /^A Foreman is still working/,
  );
  const refused = await a.remove(id);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.message, busy.body.conversations[0].refusal);
  // Stop cancels the waiting turn, with a word: the dialog must look again.
  assert.equal((await f.post(`/conversations/${id}/stop`, "")).status, 202);
  assert.equal(
    (await a.remove(id, { lastMessageId: conversation.last_message_id }))
      .status,
    409,
  );
  const shown = (await a.preview(`id=${id}`)).body as DeletePreviewDto;
  assert.deepEqual(shown, {
    conversations: [
      {
        id,
        title: "Old plan",
        lastMessageId: a.talks.conversation(id)?.last_message_id,
        archivedAt: a.talks.conversation(id)?.archived_at,
        busy: false,
        refusal: null,
      },
    ],
    messages: a.talks.messages(id).length,
    files: 0,
    workItems: 0,
    spentToday: [],
    chat: false,
  });
  // Brought back and archived again: the dialog that saw it before is refused.
  a.talks.unarchive(id);
  a.talks.archive(id);
  const [seen] = shown.conversations;
  assert.ok(seen);
  const again = await a.remove(id, { archivedAt: seen.archivedAt });
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /archived again/);
  const done = await a.remove(id);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body, { deleted: id });

  assert.equal((await a.remove(id, { lastMessageId: 1 })).status, 404);
  assert.equal((await a.preview(`id=${id}`)).status, 404);
  for (const path of [`/conversations/${id}`, `/runs/${turn.id}`])
    assert.equal((await f.call(path)).status, 404, path);
  assert.deepEqual(
    (await f.call("/conversations/search?q=Old plan")).body.conversations,
    [],
  );
});

test("a delete names exactly one scope, and the message and archiving it saw", async () => {
  const f = fixture();
  const a = archives(f);
  for (const query of ["", "id=1&home=1", "home=2", "id=x", "factory="])
    assert.equal((await a.preview(query)).status, 400, query);
  assert.equal((await a.preview("factory=nowhere")).status, 404);
  const seen = { lastMessageId: 1, archivedAt: new Date().toISOString() };
  const entry = { id: 1, ...seen };
  const home = { home: true };
  const all = async (body: unknown) =>
    (await a.send("/conversations/delete-archived", body)).status;
  for (const conversations of [
    [],
    [{ id: 1 }],
    [{ id: 1, lastMessageId: 1 }],
    [{ ...entry, archivedAt: null }],
    Array.from({ length: 10_001 }, () => entry),
  ])
    assert.equal(await all({ scope: home, conversations }), 400);
  for (const scope of [
    undefined,
    {},
    { home: false },
    { factory: f.slug, ...home },
  ])
    assert.equal(await all({ scope, conversations: [entry] }), 400);
  assert.equal(await all({ scope: home, conversations: [entry] }), 200);
  assert.equal(
    await all({ scope: { factory: "nowhere" }, conversations: [entry] }),
    404,
  );
  for (const body of [{}, { lastMessageId: 1 }, { archivedAt: "today" }])
    assert.equal((await a.send("/conversations/1/delete", body)).status, 400);
});

test("delete all: only what the dialog showed and what has not changed since; the rest is skipped with its reason (#237, V16)", async () => {
  const f = fixture();
  f.registry.holdReason = () => null;
  const a = archives(f);
  const factoryId = f.store.repos.factories.defaultFactory().id;
  const [one, two, back, replied, waiting, twice] = [
    ...["a", "b", "c", "d", "e", "f"],
  ].map((title) => a.archived(factoryId, title)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const shown = (await a.preview(`factory=${f.slug}`)).body as DeletePreviewDto;
  assert.equal(shown.conversations.length, 6);

  a.talks.unarchive(back);
  a.talks.addMessage(replied, { author: "operator", body: "One more thing" });
  a.talks.archive(replied);
  // Brought back and archived again, with no word in it.
  a.talks.unarchive(twice);
  a.talks.archive(twice);
  f.store.repos.runs.createConversationTurn({
    conversation_id: waiting,
    factory_id: factoryId,
    agent: "foreman",
    harness: "claude",
    model: null,
    input: "",
    session_id: null,
  });
  const late = a.archived(factoryId, "archived after the dialog opened");

  const result = await a.removeAll(shown);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.deleted.sort(), [one, two]);
  assert.deepEqual(
    new Map(
      (result.body as DeleteArchivedDto).skipped.map((s) => [s.id, s.reason]),
    ),
    new Map([
      [waiting, "busy"],
      [replied, "changed"],
      [back, "not_archived"],
      [twice, "rearchived"],
    ]),
  );
  for (const id of [back, replied, waiting, twice, late])
    assert.ok(a.talks.conversation(id), String(id));
  // Sent twice, the deleted ones are only reported.
  assert.deepEqual((await a.removeAll(shown)).body.deleted, []);
});

test("one failure in a bulk delete stops no other, and undoes only itself", async () => {
  const f = fixture();
  const a = archives(f);
  const [first, broken, last] = ["a", "b", "c"].map((title) =>
    a.archived(null, title),
  ) as [number, number, number];
  const shown = (await a.preview("home=1")).body as DeletePreviewDto;
  f.store.db.exec(
    `CREATE TRIGGER refuse BEFORE DELETE ON conversations WHEN OLD.id = ${broken}
     BEGIN SELECT RAISE(ABORT, 'no'); END`,
  );
  const result = (await a.removeAll(shown, { home: true }))
    .body as DeleteArchivedDto;
  assert.deepEqual(result.deleted.sort(), [first, last]);
  assert.deepEqual(result.skipped, [{ id: broken, reason: "error" }]);
  assert.equal(a.talks.messages(broken).length, 1);
  assert.deepEqual(f.store.repos.kv.kvKeys("conversation-delete:"), []);
});

test("delete all covers the archive past the 100 the list shows, and only its own scope (#237, V17)", async () => {
  const f = fixture(undefined, (store) => {
    store.repos.factories.createFactory({
      ...stubFactorySeed(),
      slug: "harbor",
      name: "Harbor",
      foreman_handle: "harbor",
      definition_dir: "harbor",
    });
  });
  const a = archives(f);
  const factoryId = f.store.repos.factories.defaultFactory().id;
  const other = f.registry.get("harbor")?.record;
  assert.ok(other);
  for (let i = 0; i < 120; i++) a.archived(factoryId, `talk ${i}`);
  const active = a.talks.start(factoryId, "active").conversation.id;
  const kept = [a.archived(null, "home"), a.archived(other.id, "harbor")];
  const shown = (await a.preview(`factory=${f.slug}`)).body as DeletePreviewDto;
  assert.equal(shown.conversations.length, 120);
  assert.equal(shown.messages, 120);

  // Entries the confirmation never showed: of Home and of another factory,
  // each exactly as it is now, and one archived since with a time that is not
  // its own. That one proves only that a wrong time is refused: a hand-made
  // request with its real time and newest message would delete it, a limit the
  // Operator accepted. The UI sends only what its preview listed.
  const home = (await a.preview("home=1")).body as DeletePreviewDto;
  const harbor = (await a.preview("factory=harbor")).body as DeletePreviewDto;
  const late = a.archived(factoryId, "archived since");
  const mixed = [
    ...home.conversations,
    ...harbor.conversations,
    {
      id: late,
      title: "",
      lastMessageId: a.talks.conversation(late)?.last_message_id ?? 0,
      archivedAt: shown.conversations[0]?.archivedAt ?? "",
      busy: false,
      refusal: null,
    },
  ];
  const result = (
    await a.removeAll({ conversations: [...shown.conversations, ...mixed] })
  ).body as DeleteArchivedDto;
  assert.equal(result.deleted.length, 120);
  assert.deepEqual(result.skipped, [
    { id: kept[0], reason: "out_of_scope" },
    { id: kept[1], reason: "out_of_scope" },
    { id: late, reason: "rearchived" },
  ]);
  // Nor does Home's confirmation reach a factory's.
  assert.deepEqual((await a.removeAll(harbor, { home: true })).body.skipped, [
    { id: kept[1], reason: "out_of_scope" },
  ]);
  assert.equal((await a.remove(late)).status, 200);
  assert.deepEqual(
    (await a.preview(`factory=${f.slug}`)).body.conversations,
    [],
  );
  for (const id of [active, ...kept]) assert.ok(a.talks.conversation(id));
  assert.deepEqual(
    home.conversations.map((c) => c.id),
    [kept[0]],
  );
});

test("an open message stream says that its Conversation was deleted, and ends; a reconnect gets 404 (#237, V18)", async () => {
  const f = fixture();
  const a = archives(f);
  const id = a.archived(null, "Hi");
  const open = () =>
    f.app.request(`/api/conversations/${id}/events`, {}, bindings());
  const reader = (await open()).body?.getReader();
  assert.ok(reader);
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes('"body":"Hi"'))
    seen += decoder.decode((await reader.read()).value);
  assert.equal((await a.remove(id)).status, 200);
  // To its end: the server closes it, this client never does.
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  assert.match(seen, /event: conversation_deleted\ndata: \{"id":\d+\}/);
  assert.equal((await open()).status, 404);
});
