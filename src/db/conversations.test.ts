import assert from "node:assert/strict";
import { test } from "node:test";

import { Store, stubFactorySeed } from "../db.ts";
import type { ChangeEvent } from "./notifier.ts";
import { conversationTitle, TITLE_LENGTH } from "./conversations.ts";

function setup() {
  const store = new Store(":memory:", { defaultBudgetUsd: 5 });
  const home = store.repos.factories.defaultFactory();
  const docs = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "docs",
    name: "Docs",
    definition_dir: "/tmp/docs",
  });
  return { store, home, docs, conversations: store.repos.conversations };
}

function turn(
  store: Store,
  conversationId: number,
  factoryId: number,
  session: string | null = null,
) {
  return store.repos.runs.createConversationTurn({
    conversation_id: conversationId,
    factory_id: factoryId,
    agent: "foreman",
    harness: "claude",
    model: null,
    input: "What is open?",
    session_id: session,
  });
}

const finished = { result: "ok", error: null, num_turns: 1, duration_ms: 10 };

test("a Conversation starts with the Operator's message and is titled from its first line", () => {
  const { store, home, conversations } = setup();
  const { conversation, message } = conversations.start(
    home.id,
    "  What shipped this week?\nAnd what is stuck?  ",
  );
  assert.equal(conversation.factory_id, home.id);
  assert.equal(conversation.title, "What shipped this week?");
  assert.equal(message.author, "operator");
  assert.equal(message.body, "What shipped this week?\nAnd what is stuck?");
  assert.equal(message.factory_id, null);
  assert.throws(() => conversations.start(home.id, "   "), /starts with/);
  store.close();
});

test("a long first line is cut to the title length", () => {
  const title = conversationTitle("x".repeat(500));
  assert.equal(title.length, TITLE_LENGTH);
  assert.ok(title.endsWith("…"));
  assert.equal(conversationTitle("short"), "short");
});

test("messages keep their order, author and turn, and a cursor reads only newer ones", () => {
  const { store, home, conversations } = setup();
  const { conversation, message: first } = conversations.start(home.id, "Hi");
  const run = turn(store, conversation.id, home.id);
  const reply = conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: home.id,
    runId: run.id,
    body: "Hello",
    meta: { tools: ["mcp__nakara__list_items"] },
  });
  assert.equal(reply.factory_id, home.id);
  assert.equal(reply.run_id, run.id);
  assert.deepEqual(JSON.parse(reply.meta ?? "null"), {
    tools: ["mcp__nakara__list_items"],
  });
  assert.deepEqual(
    conversations.messages(conversation.id).map((m) => m.id),
    [first.id, reply.id],
  );
  assert.deepEqual(
    conversations.messages(conversation.id, first.id).map((m) => m.body),
    ["Hello"],
  );
  store.close();
});

test("a feed lists one factory's Conversations, or Home's, newest activity first, with reply counts", () => {
  const { store, home, docs, conversations } = setup();
  const older = conversations.start(docs.id, "Older").conversation;
  const newer = conversations.start(docs.id, "Newer").conversation;
  const homeTalk = conversations.start(null, "Across factories").conversation;
  conversations.addMessage(older.id, { author: "nakara", body: "Stopped." });
  assert.deepEqual(
    conversations.feed(docs.id).map((c) => [c.title, c.reply_count]),
    [
      ["Older", 1],
      ["Newer", 0],
    ],
  );
  assert.deepEqual(
    conversations.feed(null).map((c) => c.id),
    [homeTalk.id],
  );
  assert.deepEqual(conversations.feed(home.id), []);
  assert.equal(conversations.feed(docs.id, 1)[0]?.id, older.id);
  assert.equal(conversations.feed(docs.id)[1]?.id, newer.id);
  store.close();
});

test("writes tell live clients which Conversation changed", async () => {
  const { store, home, conversations } = setup();
  const seen: ChangeEvent[] = [];
  store.changes.on("change", (e) => seen.push(e));
  const { conversation } = conversations.start(home.id, "Hi");
  conversations.addMessage(conversation.id, { author: "nakara", body: "x" });
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  assert.ok(seen.some((e) => e.type === "conversations"));
  assert.ok(
    seen.some(
      (e) => e.type === "conversation" && e.id === String(conversation.id),
    ),
  );
  store.close();
});

test("a Conversation Turn is billed to its factory's Daily Budget and to no Work Item", () => {
  const { store, home, docs, conversations } = setup();
  const { conversation } = conversations.start(null, "Status?");
  const item = store.createItem({
    title: "T",
    request: "R",
    source: "manual",
    factoryId: docs.id,
  });
  const run = turn(store, conversation.id, docs.id);
  assert.equal(run.item_id, null);
  assert.equal(run.role, "foreman");
  assert.equal(run.agent_type, "FOREMAN");
  assert.equal(run.status, "queued");
  store.repos.runs.finishRun(run.id, {
    ...finished,
    status: "succeeded",
    cost_usd: 0.4,
    session_id: "s-1",
    log_path: null,
  });
  const itemRun = store.createRun({
    item_id: item.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "go",
    session_id: null,
    status: "queued",
  });
  assert.equal(itemRun.factory_id, docs.id);
  store.repos.runs.finishRun(itemRun.id, {
    ...finished,
    status: "failed",
    cost_usd: 1,
    session_id: null,
    log_path: null,
  });
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(store.repos.runs.spentSince(docs.id, today), 1.4);
  assert.equal(store.repos.runs.spentSince(home.id, today), 0);
  // The turn counts toward no item's run limit or cost.
  assert.equal(store.item(item.id)?.run_count, 1);
  store.close();
});

test("the Work Item views of runs never show a Conversation Turn", () => {
  const { store, home, conversations } = setup();
  const { conversation } = conversations.start(home.id, "Hi");
  const run = turn(store, conversation.id, home.id);
  assert.equal(store.runById(run.id), undefined);
  assert.deepEqual(store.queuedRuns(), []);
  store.repos.runs.markRunStarted(run.id, "/tmp/log");
  assert.deepEqual(store.runningRuns(), []);
  assert.deepEqual(store.runsForAgent("foreman"), []);
  assert.equal(store.lastEndedRun("claude"), undefined);
  assert.equal(store.repos.runs.conversationTurn(run.id)?.status, "running");
  assert.deepEqual(
    store.repos.runs.conversationTurns(conversation.id).map((r) => r.id),
    [run.id],
  );
  store.close();
});

test("a Conversation resumes the latest session of each factory's Foreman", () => {
  const { store, home, docs, conversations } = setup();
  const { conversation } = conversations.start(null, "Hi");
  turn(store, conversation.id, home.id, "home-1");
  turn(store, conversation.id, docs.id, "docs-1");
  turn(store, conversation.id, home.id, "home-2");
  turn(store, conversation.id, home.id);
  const runs = store.repos.runs;
  assert.equal(
    runs.latestConversationSession(conversation.id, home.id),
    "home-2",
  );
  assert.equal(
    runs.latestConversationSession(conversation.id, docs.id),
    "docs-1",
  );
  const other = conversations.start(null, "Other").conversation;
  assert.equal(runs.latestConversationSession(other.id, home.id), undefined);
  store.close();
});

test("a turn a stopped Nakara left running is interrupted, not resumed, and keeps its cost", () => {
  const { store, home, conversations } = setup();
  const { conversation } = conversations.start(home.id, "Hi");
  const run = turn(store, conversation.id, home.id);
  store.repos.runs.markRunStarted(run.id, "/tmp/log");
  store.db
    .prepare(
      "UPDATE runs SET instance_id = 'dead', cost_usd = 0.2 WHERE id = ?",
    )
    .run(run.id);
  assert.deepEqual(store.recoverOrphanedRuns(), []);
  const ended = store.repos.runs.conversationTurn(run.id);
  assert.equal(ended?.status, "interrupted");
  assert.match(ended?.error ?? "", /restarted/);
  assert.equal(ended?.cost_usd, 0.2);
  assert.ok(ended?.ended_at);
  assert.equal(store.repos.runs.conversationTurns(conversation.id).length, 1);
  store.close();
});

test("deleting a factory takes its Conversations and its Foreman's part in Home ones, and nothing else", () => {
  const { store, home, docs, conversations } = setup();
  const own = conversations.start(docs.id, "Docs only").conversation;
  turn(store, own.id, docs.id);
  const kept = conversations.start(home.id, "Default only").conversation;
  const shared = conversations.start(null, "Both").conversation;
  const docsTurn = turn(store, shared.id, docs.id);
  const homeTurn = turn(store, shared.id, home.id);
  for (const [factoryId, runId] of [
    [docs.id, docsTurn.id],
    [home.id, homeTurn.id],
  ] as const)
    conversations.addMessage(shared.id, {
      author: "foreman",
      factoryId,
      runId,
      body: `from ${factoryId}`,
    });
  store.repos.factories.deleteFactory(docs.id);
  assert.equal(conversations.conversation(own.id), undefined);
  assert.ok(conversations.conversation(kept.id));
  assert.deepEqual(
    conversations.messages(shared.id).map((m) => m.body),
    ["Both", `from ${home.id}`],
  );
  assert.deepEqual(
    store.repos.runs.conversationTurns(shared.id).map((r) => r.id),
    [homeTurn.id],
  );
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
  store.close();
});

test("an archived Conversation leaves the feed for the archived one, and an Operator message brings it back (#183)", () => {
  const { store, docs, conversations } = setup();
  const a = conversations.start(docs.id, "First").conversation;
  const b = conversations.start(docs.id, "Second").conversation;
  assert.equal(conversations.archive(a.id), true);
  assert.equal(conversations.archive(a.id), false);
  assert.deepEqual(
    conversations.feed(docs.id).map((c) => c.id),
    [b.id],
  );
  conversations.archive(b.id);
  // Newest archive first; ids break a tie in the same millisecond.
  assert.deepEqual(
    conversations.feed(docs.id, 100, { archived: true }).map((c) => c.id),
    [b.id, a.id],
  );
  // A Foreman or Nakara message leaves it archived; the Operator's does not.
  conversations.addMessage(a.id, { author: "nakara", body: "Digest." });
  assert.notEqual(conversations.conversation(a.id)?.archived_at, null);
  conversations.addMessage(a.id, { author: "operator", body: "Again?" });
  assert.equal(conversations.conversation(a.id)?.archived_at, null);
  assert.equal(conversations.unarchive(b.id), true);
  assert.equal(conversations.unarchive(b.id), false);
  assert.deepEqual(conversations.feed(docs.id, 100, { archived: true }), []);
  store.close();
});

test("the sweep archives only idle Conversations with no Work Item, no offer and no turn in flight (#183)", () => {
  const { store, docs, conversations } = setup();
  const idle = conversations.start(docs.id, "Idle").conversation;
  const made = conversations.start(docs.id, "Made a Work Item").conversation;
  store.createItem({
    title: "T",
    request: "R",
    source: "conversation",
    factoryId: docs.id,
    conversationId: made.id,
  });
  const offered = conversations.start(docs.id, "Offered").conversation;
  conversations.addMessage(offered.id, {
    author: "foreman",
    factoryId: docs.id,
    runId: turn(store, offered.id, docs.id).id,
    body: "Make it a Work Item?",
    meta: { offer: { title: "Old offer", summary: "Ignored." } },
  });
  const answering = conversations.start(docs.id, "Answering").conversation;
  turn(store, answering.id, docs.id);
  const report = conversations.post(null, "Daily digest", {
    body: "Digest",
    meta: { report: {} },
  }).conversation;
  const archived = conversations.start(
    docs.id,
    "Already archived",
  ).conversation;
  conversations.archive(archived.id);

  // Nothing is idle before every message.
  assert.deepEqual(conversations.archiveIdle("2000-01-01T00:00:00.000Z"), []);
  const later = new Date(Date.now() + 60_000).toISOString();
  assert.deepEqual(
    conversations.archiveIdle(later).sort((x, y) => x - y),
    [idle.id, report.id],
  );
  assert.deepEqual(conversations.archiveIdle(later), []);
  store.close();
});

test("search finds titles in every factory and Home, archived ones included, with % and _ taken as text (#183)", () => {
  const { store, docs, conversations } = setup();
  const release = conversations.start(docs.id, "Release plan").conversation;
  const home = conversations.start(null, "release notes").conversation;
  conversations.archive(home.id);
  conversations.start(docs.id, "100% done");
  conversations.start(docs.id, "snake_case names");
  assert.deepEqual(
    conversations.search("RELEASE").map((c) => c.id),
    [home.id, release.id],
  );
  assert.deepEqual(
    conversations.search("%").map((c) => c.title),
    ["100% done"],
  );
  assert.deepEqual(
    conversations.search("e_c").map((c) => c.title),
    ["snake_case names"],
  );
  assert.equal(conversations.search("Release", 1).length, 1);
  store.close();
});

test("unread: the Foreman's and Nakara's messages past the read mark, per Conversation and per factory, archived ones not counted (#183)", () => {
  const { store, docs, conversations } = setup();
  const a = conversations.start(docs.id, "First").conversation;
  const b = conversations.start(docs.id, "Second").conversation;
  const home = conversations.post(null, "Daily digest", { body: "Digest" });
  // The Operator's own first message is no news.
  assert.deepEqual(conversations.unreadCounts([a.id, b.id]), new Map());
  const answer = (id: number) =>
    conversations.addMessage(id, {
      author: "foreman",
      factoryId: docs.id,
      runId: turn(store, id, docs.id).id,
      body: "An answer.",
    });
  const first = answer(a.id);
  const second = answer(a.id);
  answer(b.id);
  assert.deepEqual(
    conversations.unreadCounts([a.id, b.id, home.conversation.id]),
    new Map([
      [a.id, 2],
      [b.id, 1],
      [home.conversation.id, 1],
    ]),
  );
  assert.deepEqual(
    conversations
      .unreadByFactory()
      .map((r) => ({ ...r }))
      .sort((x, y) => (x.factory_id ?? 0) - (y.factory_id ?? 0)),
    [
      { factory_id: null, conversations: 1 },
      { factory_id: docs.id, conversations: 2 },
    ],
  );

  // The mark moves forward only, and never past the last message.
  assert.equal(conversations.markRead(a.id, first.id), true);
  assert.equal(conversations.unreadCounts([a.id]).get(a.id), 1);
  assert.equal(conversations.markRead(a.id, 0), false);
  assert.equal(conversations.markRead(a.id, second.id + 100), true);
  assert.equal(conversations.conversation(a.id)?.read_message_id, second.id);
  assert.equal(conversations.unreadCounts([a.id]).get(a.id), undefined);

  // An Operator message reads everything before it.
  answer(b.id);
  conversations.addMessage(b.id, { author: "operator", body: "Thanks" });
  assert.equal(conversations.unreadCounts([b.id]).get(b.id), undefined);

  // Archived: no count.
  conversations.archive(home.conversation.id);
  assert.deepEqual(conversations.unreadByFactory(), []);
  store.close();
});
