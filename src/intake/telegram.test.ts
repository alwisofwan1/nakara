import { after, type TestContext, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { deleteConversation } from "../orchestrator/conversation-delete.ts";
import type { Factory } from "../orchestrator/factory.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { filesDir, storePending } from "../runner/attachments.ts";
import { envSecrets, Logger } from "../telemetry/log.ts";
import { Metrics } from "../telemetry/metrics.ts";
import { type TelegramApi, TelegramBridge, telegramHtml } from "./telegram.ts";

/** The first bytes of a JPEG: enough for the content check. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

/** A bridge over the in-memory default factory and, with `docs`, a second factory "Docs" (@docs). */
// Never the default data directory: a delete removes files from it (#237).
const DATA = mkdtempSync(join(tmpdir(), "nakara-telegram-"));
after(() => rmSync(DATA, { recursive: true, force: true }));

function setup(env: NodeJS.ProcessEnv = {}, { docs = false } = {}) {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  if (docs)
    store.repos.factories.createFactory({
      ...stubFactorySeed(),
      slug: "documentation",
      name: "Docs",
      foreman_handle: "docs",
      definition_dir: "docs",
    });
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_DATA_DIR: mkdtempSync(join(DATA, "d-")), ...env }),
  );
  for (const f of registry.factories) f.pump = async () => {}; // no foreman turns in tests
  registry.pump = async () => {}; // Conversation Turns stay queued for the test to read
  const factory = registry.default;
  const calls: [string, Record<string, unknown>][] = [];
  let nextId = 100;
  const api = async (method: string, body: Record<string, unknown>) => {
    calls.push([method, body]);
    return { message_id: nextId++, chat: { id: 42 } };
  };
  const bridge = new TelegramBridge(registry, api, "42");
  const item = store.createItem({
    title: "Add login",
    request: "r",
    source: "manual",
  });
  return { store, registry, factory, calls, bridge, item };
}
const msg = (text: string, chat = 42, reply?: number) => ({
  update_id: 1,
  message: {
    message_id: 7,
    chat: { id: chat },
    text,
    ...(reply ? { reply_to_message: { message_id: reply } } : {}),
  },
});

test("spec approval: buttons out, approve and request-changes in", async () => {
  const { store, calls, bridge, item } = setup();
  const approval = store.addApproval(
    item.id,
    "spec",
    "s",
    "https://github.com/o/r/pull/1",
  );
  store.addMessage(item.id, "factory", "Spec ready for approval");
  await bridge.flush();
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  const [method, body] = calls[0]!;
  assert.equal(method, "sendMessage");
  assert.match(String(body.text), /^#1 Add login\nNeeds you · spec\n\nSpec/);
  assert.ok(JSON.stringify(body.reply_markup).includes(`a:${approval}:y`));

  // Request changes, then reply to the prompt with the feedback.
  await bridge.handle({
    update_id: 2,
    callback_query: {
      id: "c",
      data: `a:${approval}:n`,
      message: { message_id: 100, chat: { id: 42 } },
    },
  });
  const prompt = 100 + calls.length - 1; // ids count every call; the prompt was the last one
  await bridge.handle(msg("keep the URL whole", 42, prompt));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.approval(approval)!.status, "rejected");
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.approval(approval)!.answer, "keep the URL whole");

  const second = store.addApproval(item.id, "spec", "s2", "u");
  await bridge.handle({
    update_id: 3,
    callback_query: {
      id: "d",
      data: `a:${second}:y`,
      message: { message_id: 100, chat: { id: 42 } },
    },
  });
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.approval(second)!.status, "approved");
});

test("notifications carry the state label and link to the Work Item page", async () => {
  const { store, calls, bridge, item } = setup({
    NAKARA_PUBLIC_URL: "https://nakara.example/proxy/7788/",
  });
  const question = store.addApproval(item.id, "question", "Which repo?", null);
  store.addMessage(item.id, "factory", "Which repo?");
  await bridge.flush();
  store.resolveApproval(question, "rejected", "the sandbox");
  store.updateItem(item.id, {
    stage: "handoff",
    pr_url: "https://github.com/o/r/pull/14",
  });
  store.addMessage(item.id, "factory", "PR ready");
  await bridge.flush();
  assert.deepEqual(
    calls.map(([, b]) => String(b.text).split("\n").slice(0, 3)),
    [
      [
        "#1 Add login",
        "Needs you · question",
        "https://nakara.example/proxy/7788/items/1",
      ],
      [
        "#1 Add login",
        "Handoff · PR #14",
        "https://nakara.example/proxy/7788/items/1",
      ],
    ],
  );
});

test("replies answer questions or message the item; other chats are ignored", async () => {
  const { store, calls, bridge, item } = setup();
  const question = store.addApproval(item.id, "question", "Which repo?", null);
  store.addMessage(item.id, "factory", "Which repo?");
  await bridge.flush();
  await bridge.handle(msg("the sandbox", 999, 100));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.approval(question)!.status, "pending");
  await bridge.handle(msg("the sandbox", 42, 100));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.approval(question)!.answer, "the sandbox");
  await bridge.handle(msg("also add tests", 42, 100));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.messages(item.id).at(-1)!.body, "also add tests");
  const again = store.addApproval(item.id, "question", "Which branch?", null);
  await bridge.handle(msg(`#${item.id} main`));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.approval(again)!.answer, "main");
  await bridge.handle(msg(`#${item.id} thanks`));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.equal(store.messages(item.id).at(-1)!.body, "thanks");
  assert.ok(
    calls.every(([, b]) => b.chat_id === undefined || b.chat_id === "42"),
  );
});

test("new text needs a telegram/message automation", async () => {
  const { store, factory, calls, bridge } = setup();
  await bridge.handle(msg("work: Fix the footer\nIt overlaps on mobile"));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.match(String(calls.at(-1)![1].text), /telegram\/message trigger/);
  factory.definition = telegramAutomation;
  await bridge.handle(msg("/start"));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.match(String(calls.at(-1)![1].text), /^Ask the Foreman/);
  await bridge.handle(msg("work: Fix the footer\nIt overlaps on mobile"));
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  const created = store.itemBySourceRef("telegram:42:7")!;
  assert.equal(created.title, "Fix the footer");
  assert.equal(created.automation, "tg");
});

test("a leading @handle routes a new request to that factory, no handle to the first", async () => {
  const { store, registry, calls, bridge } = setup({}, { docs: true });
  const [first, docs] = registry.factories as [Factory, Factory];
  first.definition = telegramAutomation;
  docs.definition = telegramAutomation;
  const created = async (text: string, id: number) => {
    await bridge.handle({
      ...msg(text),
      message: { ...msg(text).message, message_id: id },
    });
    // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
    return store.itemBySourceRef(`telegram:42:${id}`)!;
  };

  const byHandle = await created(
    "work: @Docs Fix the README\nThe links are dead",
    1,
  );
  assert.equal(byHandle.factory_id, docs.record?.id);
  assert.equal(byHandle.title, "Fix the README");
  assert.equal(byHandle.request, "Fix the README\nThe links are dead");
  assert.equal(
    calls.at(-1)?.[1].text,
    `Created #${byHandle.id} in Docs. Reply here to add to it.`,
  );
  assert.equal(
    (await created("work: @documentation Add a FAQ", 2)).factory_id,
    docs.record?.id,
  );
  assert.equal(
    (await created("WORK: Fix the footer", 3)).factory_id,
    first.record?.id,
  );

  const unknown =
    "Unknown handle @nobody. Start a request with one of @foreman or @default (Default), @docs or @documentation (Docs), or with no handle for Default.";
  await bridge.handle(msg("work: @nobody Fix the footer"));
  assert.equal(calls.at(-1)?.[1].text, unknown);
  // A bare handle is not a request.
  await bridge.handle(msg("work: @nobody"));
  assert.equal(calls.at(-1)?.[1].text, unknown);
  await bridge.handle(msg("work: @docs"));
  assert.equal(
    calls.at(-1)?.[1].text,
    'Send the request after the handle: "@docs <request>".',
  );
  assert.equal(store.itemBySourceRef("telegram:42:7"), undefined);
});

test("a handle to a factory without a telegram/message automation names that factory", async () => {
  const { store, factory, calls, bridge } = setup({}, { docs: true });
  factory.definition = telegramAutomation;
  await bridge.handle(msg("work: @docs Fix the README"));
  assert.equal(
    calls.at(-1)?.[1].text,
    "Docs has no automation with a telegram/message trigger.",
  );
  assert.equal(store.itemBySourceRef("telegram:42:7"), undefined);
});

test("notifications start with the factory name only when there are several factories", async () => {
  const one = setup();
  one.store.addMessage(one.item.id, "factory", "Hello");
  await one.bridge.flush();
  // biome-ignore lint/style/noNonNullAssertion: Keep a missing fixture value as a hard failure rather than adding optional access.
  assert.match(String(one.calls[0]![1].text), /^#1 Add login\n/);

  const { store, registry, calls, bridge, item } = setup({}, { docs: true });
  const docs = registry.get("documentation");
  const other = store.createItem({
    title: "Fix README",
    request: "r",
    source: "manual",
    factoryId: docs?.record?.id,
  });
  store.addMessage(item.id, "factory", "Hello");
  store.addMessage(other.id, "factory", "Hello");
  await bridge.flush();
  assert.deepEqual(
    calls.map(([, b]) => String(b.text).split("\n")[0]),
    ["[Default] #1 Add login", "[Docs] #2 Fix README"],
  );
});

const telegramAutomation = {
  automations: [
    {
      name: "tg",
      agent: "foreman",
      instructions: "",
      frontmatter: {
        enabled: true,
        triggers: [{ provider: "telegram", event: "message" }],
      },
    },
  ],
} as unknown as Factory["definition"];

const BOT_TOKEN = "123456789:AAH-abcdefghijklmnopqrstuvwxyz012345";

/** A bridge whose getUpdates answers once with `first`, then waits for stop(). */
function polling(t: TestContext, first: () => Promise<unknown>) {
  // The 10 s back-off after a failed poll never fires.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const lines: string[] = [];
  const registry = new FactoryRegistry(store, loadConfig({}), {
    log: new Logger({
      write: (l) => lines.push(l),
      secrets: envSecrets({ NAKARA_TELEGRAM_BOT_TOKEN: BOT_TOKEN }),
    }),
    metrics: new Metrics(),
  });
  const factory = registry.default;
  factory.pump = async () => {};
  let polls = 0;
  const api: TelegramApi = (method, _body, signal) => {
    if (method === "getUpdates" && polls++ === 0) return first();
    if (method === "sendMessage")
      return Promise.reject(
        new Error(`fetch https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`),
      );
    return new Promise((_, reject) =>
      signal?.addEventListener("abort", () => reject(new Error("aborted"))),
    );
  };
  const bridge = new TelegramBridge(registry, api, "");
  t.after(() => bridge.stop());
  const until = async (done: () => boolean) => {
    while (!done()) await new Promise((r) => setImmediate(r));
  };
  return {
    store,
    factory,
    bridge,
    lines,
    until,
    metrics: factory.telemetry.metrics,
  };
}

test("a failed Telegram poll is counted and logged without the bot token", async (t) => {
  const { bridge, lines, until, metrics } = polling(t, () =>
    Promise.reject(
      new Error(
        `request to https://api.telegram.org/bot${BOT_TOKEN}/getUpdates failed`,
      ),
    ),
  );
  bridge.start();
  await until(() => metrics.pollErrors.get({ source: "telegram" }) === 1);
  assert.equal(metrics.lastPoll.get({ source: "telegram" }), undefined);
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]?.includes(BOT_TOKEN), lines[0]);
  assert.ok(!lines[0]?.includes("AAH-abcdefghij"), lines[0]);
  const logged = JSON.parse(lines[0] ?? "{}");
  assert.equal(logged.event, "intake.poll_failed");
  assert.equal(logged.source, "telegram");
  assert.match(logged.error, /bot\[redacted\]\/getUpdates/);
});

test("a failed Telegram delivery is counted and logged without the bot token", async (t) => {
  const { store, bridge, lines, metrics } = polling(t, async () => []);
  const item = store.createItem({ title: "T", request: "r", source: "manual" });
  store.addMessage(item.id, "factory", "Hello");
  await bridge.flush();
  assert.equal(metrics.pollErrors.get({ source: "telegram" }), 1);
  assert.ok(!lines.join("\n").includes(BOT_TOKEN));
  assert.equal(JSON.parse(lines[0] ?? "{}").event, "telegram.send_failed");
});

test("a completed Telegram poll stamps the last poll time", async (t) => {
  const { bridge, until, metrics } = polling(t, async () => []);
  const before = Date.now() / 1000;
  bridge.start();
  await until(() => metrics.lastPoll.get({ source: "telegram" }) !== undefined);
  assert.ok((metrics.lastPoll.get({ source: "telegram" }) ?? 0) >= before);
  assert.equal(metrics.pollErrors.get({ source: "telegram" }), 0);
});

test("a message after deleting the factory with the newest messages is still sent (#52)", async () => {
  const { store, calls, bridge, item } = setup({}, { docs: true });
  const docs = store.repos.factories.factories()[1];
  assert.ok(docs);
  const gone = store.createItem({
    title: "Docs page",
    request: "r",
    source: "manual",
    factoryId: docs.id,
  });
  store.addMessage(gone.id, "factory", "one");
  store.addMessage(gone.id, "factory", "two");
  await bridge.flush();
  assert.equal(calls.length, 2);
  store.updateItem(gone.id, { stage: "complete" });
  store.repos.factories.deleteFactory(docs.id);

  // Without AUTOINCREMENT the new message took a freed id, at or below tg:cursor.
  store.addMessage(item.id, "factory", "after the delete");
  assert.ok(store.lastMessageId() > Number(store.getKv("tg:cursor")));
  await bridge.flush();
  assert.equal(calls.length, 3);
  assert.match(String(calls[2]?.[1].text), /after the delete$/);
});

/** The Conversations in the store, oldest first, with what the Operator said. */
function conversations(store: Store) {
  const found = [];
  for (let id = 1; ; id += 1) {
    const c = store.repos.conversations.conversation(id);
    if (!c) return found;
    found.push({
      id: c.id,
      factory: c.factory_id,
      // What the Operator said; Nakara's notes (a held turn) aside.
      said: store.repos.conversations
        .messages(c.id)
        .filter((m) => m.author === "operator")
        .map((m) => m.body),
    });
  }
}

test("a plain message asks the Foreman: it starts a Conversation bound to the answer it is given; a reply to the answer continues it (#179)", async () => {
  const { store, registry, calls, bridge } = setup({}, { docs: true });
  const [first, docs] = registry.factories as [Factory, Factory];
  await bridge.handle(msg("What is open?"));
  const [asked] = conversations(store);
  assert.deepEqual(asked?.said, ["What is open?"]);
  assert.equal(asked?.factory, first.record?.id);
  // One message stands for the answer until it comes, with Stop.
  const [method, body] = calls.at(-1) ?? [];
  assert.equal(method, "sendMessage");
  assert.match(String(body?.text), /Foreman of Default/);
  assert.ok(JSON.stringify(body?.reply_markup).includes(`s:${asked?.id}`));
  const answer = 100 + calls.length - 1;

  await bridge.handle(msg("And stuck?", 42, answer));
  assert.deepEqual(conversations(store)[0]?.said, [
    "What is open?",
    "And stuck?",
  ]);
  assert.equal(conversations(store).length, 1);
  // /work in a Conversation asks for a draft, as in the web thread (#180).
  const later = 100 + calls.length - 1;
  await bridge.handle(msg("/work", 42, later));
  assert.equal(conversations(store)[0]?.said.at(-1), "/work");

  // A leading @handle asks that factory's Foreman, in a new Conversation.
  await bridge.handle(msg("@docs What is open?"));
  const inDocs = conversations(store).at(-1);
  assert.equal(inDocs?.factory, docs.record?.id);
  assert.deepEqual(inDocs?.said, ["What is open?"]);
  // No Work Item was made by any of it.
  assert.equal(store.items({ open: true }).length, 1);
});

test("work: makes a Work Item at once, as a request did before; /work outside a Conversation says how to ask (#179)", async () => {
  const { store, factory, calls, bridge } = setup();
  factory.definition = telegramAutomation;
  await bridge.handle(msg("work: Fix the footer"));
  assert.equal(store.itemBySourceRef("telegram:42:7")?.title, "Fix the footer");
  assert.equal(conversations(store).length, 0);
  await bridge.handle(msg("/work"));
  assert.match(String(calls.at(-1)?.[1].text), /work: <request>/);
  assert.equal(conversations(store).length, 0);
});

test("a reply to a Work Item's notification still goes to the Work Item, never to a Conversation (#179)", async () => {
  const { store, bridge, item } = setup();
  store.addMessage(item.id, "factory", "Started.");
  await bridge.flush();
  await bridge.handle(msg("also add tests", 42, 100));
  assert.equal(store.messages(item.id).at(-1)?.body, "also add tests");
  assert.equal(conversations(store).length, 0);
});

test("the Foreman's answer streams into the one message, an edit at most every 1.5 s, then the answer replaces it with Make it a Work Item (#179)", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const { store, registry, calls, bridge } = setup();
  registry.holdReason = () => null; // the turn may start: no note that it waits
  bridge.streamAnswers();
  t.after(() => bridge.stop());
  await bridge.handle(msg("Imports fail at night"));
  const answer = 100 + calls.length - 1;
  const [conversation] = conversations(store);
  assert.ok(conversation);
  const turn = store.repos.runs.conversationTurns(conversation.id)[0];
  assert.ok(turn);
  const live = registry.conversationLive;
  const edits = () =>
    calls.filter(
      ([m, b]) => m === "editMessageText" && b.message_id === answer,
    );
  const delta = (text: string, tools: string[]) =>
    live.emit("delta", {
      conversationId: conversation.id,
      turnId: turn.id,
      text,
      tools,
    });

  delta("", ["mcp__nakara__list_work_items"]);
  assert.equal(edits().length, 1);
  // What it is doing now, while it has written nothing.
  assert.match(String(edits()[0]?.[1].text), /list_work_items/);
  delta("Two imports failed", ["mcp__nakara__list_work_items"]);
  delta("Two imports failed last night.", [
    "mcp__nakara__list_work_items",
    "mcp__nakara__get_run",
  ]);
  assert.equal(edits().length, 1);
  t.mock.timers.tick(1500);
  assert.equal(edits().length, 2);
  const streaming = edits()[1]?.[1];
  assert.match(String(streaming?.text), /^Two imports failed last night\./);
  assert.match(String(streaming?.text), /get_run/);
  assert.ok(
    JSON.stringify(streaming?.reply_markup).includes(`s:${conversation.id}`),
  );
  live.emit("end", { conversationId: conversation.id, turnId: turn.id });

  // The stored answer replaces it, with the offer's button and no Stop.
  const offer = {
    title: "Retry failed imports",
    repository: null,
    summary: "Retry twice.",
  };
  const answered = store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: store.repos.factories.defaultFactory().id,
    runId: turn.id,
    body: "Two imports failed last night. Retry them?",
    meta: { offer },
  });
  await bridge.flush();
  const final = edits().at(-1)?.[1];
  assert.equal(edits().length, 3);
  assert.equal(final?.text, "Two imports failed last night. Retry them?");
  const markup = JSON.stringify(final?.reply_markup);
  assert.ok(markup.includes(`w:${answered.id}`));
  assert.ok(markup.includes("Make it a Work Item"));
  assert.ok(!markup.includes(`s:${conversation.id}`));
  // Delivered once.
  await bridge.flush();
  assert.equal(edits().length, 3);
  assert.equal(calls.filter(([m]) => m === "sendMessage").length, 1);
});

test("a later message in a bound Conversation, asked from the web, reaches the chat as a new message (#179)", async () => {
  const { store, registry, calls, bridge } = setup();
  await bridge.handle(msg("What is open?"));
  const [conversation] = conversations(store);
  assert.ok(conversation);
  const turn = store.repos.runs.conversationTurns(conversation.id)[0];
  assert.ok(turn);
  const factoryId = store.repos.factories.defaultFactory().id;
  store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId,
    runId: turn.id,
    body: "Two items.",
  });
  await bridge.flush();
  registry.conversations.reply(conversation.id, "And stuck? (from the desk)");
  store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId,
    runId: turn.id,
    body: "None stuck.",
  });
  await bridge.flush();
  const sent = calls
    .filter(([m]) => m === "sendMessage")
    .map(([, b]) => b.text);
  assert.equal(sent.at(-1), "None stuck.");
  // Delivered into the chat, the answers count as read (#183).
  assert.deepEqual(
    store.repos.conversations.unreadCounts([conversation.id]),
    new Map(),
  );
  // A reply to it goes on in the same Conversation.
  await bridge.handle(msg("Thanks", 42, 100 + calls.length - 1));
  assert.equal(conversations(store)[0]?.said.at(-1), "Thanks");
});

test("from the phone: ask, tap Make it a Work Item on the answer, and the Work Item starts from the Conversation (#179)", async () => {
  const { store, registry, calls, bridge } = setup();
  registry.holdReason = () => null;
  assert.ok((await registry.default.reloadDefinition()).ok);
  await bridge.handle(msg("Imports fail at night"));
  const [conversation] = conversations(store);
  assert.ok(conversation);
  const turn = store.repos.runs.conversationTurns(conversation.id)[0];
  assert.ok(turn);
  const offer = {
    title: "Retry failed imports",
    repository: null,
    summary: "Retry twice, then alert #ops.",
    spec: true,
  };
  const answered = store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: store.repos.factories.defaultFactory().id,
    runId: turn.id,
    body: "Retry them twice?",
    meta: { offer },
  });
  await bridge.flush();
  const answer = Number(
    calls.findLast(([m]) => m === "editMessageText")?.[1].message_id,
  );
  const tap = (data: string) =>
    bridge.handle({
      update_id: 9,
      callback_query: {
        id: "c",
        data,
        message: { message_id: answer, chat: { id: 42 } },
      },
    });

  await tap(`w:${answered.id}`);
  const made = store
    .items({ open: true })
    .find((i) => i.title === "Retry failed imports");
  assert.ok(made);
  assert.equal(made.conversation_id, conversation.id);
  assert.equal(made.source, "conversation");
  assert.equal(made.spec_requested, 1);
  // The button goes; the Conversation says what was made, and so does the chat.
  assert.ok(
    calls.some(
      ([m, b]) =>
        m === "editMessageReplyMarkup" &&
        b.message_id === answer &&
        JSON.stringify(b.reply_markup) === '{"inline_keyboard":[]}',
    ),
  );
  await bridge.flush();
  assert.match(
    String(calls.filter(([m]) => m === "sendMessage").at(-1)?.[1].text),
    new RegExp(`^Created #${made.id} Retry failed imports`),
  );
  // A second tap makes nothing more.
  await tap(`w:${answered.id}`);
  assert.equal(
    store
      .items({ open: true })
      .filter((i) => i.title === "Retry failed imports").length,
    1,
  );
});

test("Stop on the answer stops the Foreman's turn; a refused draft says why (#179)", async () => {
  const { store, registry, calls, bridge } = setup();
  registry.holdReason = () => null;
  await bridge.handle(msg("What is open?"));
  const [conversation] = conversations(store);
  assert.ok(conversation);
  await bridge.handle({
    update_id: 9,
    callback_query: {
      id: "c",
      data: `s:${conversation.id}`,
      message: { message_id: 100, chat: { id: 42 } },
    },
  });
  assert.equal(
    store.repos.runs.conversationTurns(conversation.id)[0]?.status,
    "cancelled",
  );
  // An offer the factory refuses (no definition loaded) makes nothing, and says why.
  const answered = store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: store.repos.factories.defaultFactory().id,
    runId: store.repos.runs.conversationTurns(conversation.id)[0]?.id ?? 0,
    body: "Retry them?",
    meta: { offer: { title: "T", repository: null, summary: "S" } },
  });
  await bridge.handle({
    update_id: 10,
    callback_query: {
      id: "c",
      data: `w:${answered.id}`,
      message: { message_id: 100, chat: { id: 42 } },
    },
  });
  assert.match(String(calls.at(-1)?.[1].text), /No valid definition/);
  assert.equal(store.items({ open: true }).length, 1);
});

test("a message without a reply goes on in the chat's last Conversation for two hours; /new or an @handle starts a new one (#179)", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T09:00:00Z"),
  });
  const { store, calls, bridge } = setup({}, { docs: true });
  await bridge.handle(msg("halooo"));
  await bridge.handle(msg("buatkan pantun dong"));
  assert.equal(conversations(store).length, 1);
  assert.deepEqual(conversations(store)[0]?.said, [
    "halooo",
    "buatkan pantun dong",
  ]);

  t.mock.timers.tick(2 * 60 * 60 * 1000 + 1);
  await bridge.handle(msg("new topic"));
  assert.equal(conversations(store).length, 2);

  await bridge.handle(msg("/new"));
  assert.match(String(calls.at(-1)?.[1].text), /new Conversation/);
  await bridge.handle(msg("fresh start"));
  assert.equal(conversations(store).length, 3);
  await bridge.handle(msg("/new and this too"));
  assert.deepEqual(conversations(store).at(-1)?.said, ["and this too"]);

  // An @handle asks that factory's Foreman anew, and the chat goes on there.
  await bridge.handle(msg("@docs What is open?"));
  await bridge.handle(msg("And stuck?"));
  assert.deepEqual(conversations(store).at(-1)?.said, [
    "What is open?",
    "And stuck?",
  ]);
  // /work without a reply asks the last Conversation's Foreman for a draft.
  await bridge.handle(msg("/work"));
  assert.equal(conversations(store).at(-1)?.said.at(-1), "/work");
});

test("the answer is formatted: Markdown becomes Telegram HTML, and text Telegram cannot parse goes plain (#179)", async () => {
  const { store, registry, calls, bridge } = setup();
  registry.holdReason = () => null;
  await bridge.handle(msg("pantun"));
  const [conversation] = conversations(store);
  assert.ok(conversation);
  const turn = store.repos.runs.conversationTurns(conversation.id)[0];
  assert.ok(turn);
  store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: store.repos.factories.defaultFactory().id,
    runId: turn.id,
    body: "**Pantun** for <you> & `npm test`:\n```\na < b\n```\n[docs](https://example.com/a?b=1&c=2)",
    meta: {},
  });
  await bridge.flush();
  const [, final] = calls.findLast(([m]) => m === "editMessageText") ?? [];
  assert.equal(final?.parse_mode, "HTML");
  assert.equal(
    final?.text,
    '<b>Pantun</b> for &lt;you&gt; &amp; <code>npm test</code>:\n<pre>a &lt; b\n</pre>\n<a href="https://example.com/a?b=1&amp;c=2">docs</a>',
  );
});

test("an answer Telegram cannot parse is sent again as plain text (#179)", async () => {
  const { store, registry, calls, bridge } = setup();
  registry.holdReason = () => null;
  const plain: Record<string, unknown>[] = [];
  bridge.api = async (method, body) => {
    calls.push([method, body]);
    if (body.parse_mode)
      throw new Error(
        "telegram editMessageText: Bad Request: can't parse entities",
      );
    if (method === "editMessageText") plain.push(body);
    return { message_id: 100 + calls.length, chat: { id: 42 } };
  };
  await bridge.handle(msg("pantun"));
  const [conversation] = conversations(store);
  const turn = store.repos.runs.conversationTurns(conversation?.id ?? 0)[0];
  assert.ok(conversation && turn);
  store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: store.repos.factories.defaultFactory().id,
    runId: turn.id,
    body: "**Pantun**",
  });
  await bridge.flush();
  assert.equal(plain.at(-1)?.text, "**Pantun**");
});

test("the answer comes as soon as the turn ends, and Stop after it says so quietly (#179)", async () => {
  const { store, registry, calls, bridge } = setup();
  registry.holdReason = () => null;
  bridge.streamAnswers();
  await bridge.handle(msg("halooo"));
  const [conversation] = conversations(store);
  const turn = store.repos.runs.conversationTurns(conversation?.id ?? 0)[0];
  assert.ok(conversation && turn);
  const live = registry.conversationLive;
  live.begin(conversation.id, turn.id);
  // The runner ends the stream, then stores the answer in the same tick.
  live.end(turn.id);
  store.repos.conversations.addMessage(conversation.id, {
    author: "foreman",
    factoryId: store.repos.factories.defaultFactory().id,
    runId: turn.id,
    body: "Halo!",
  });
  store.repos.runs.finishRun(turn.id, {
    status: "succeeded",
    result: "Halo!",
    error: null,
    cost_usd: 0,
    num_turns: 1,
    duration_ms: 1,
    session_id: null,
    log_path: null,
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(
    calls.findLast(([m]) => m === "editMessageText")?.[1].text,
    "Halo!",
  );
  bridge.stop();

  const sent = calls.filter(([m]) => m === "sendMessage").length;
  await bridge.handle({
    update_id: 9,
    callback_query: {
      id: "c",
      data: `s:${conversation.id}`,
      message: { message_id: 100, chat: { id: 42 } },
    },
  });
  assert.equal(calls.filter(([m]) => m === "sendMessage").length, sent);
  const toast = calls.findLast(([m]) => m === "answerCallbackQuery")?.[1];
  assert.match(String(toast?.text), /already answered|No Foreman/);
});

test("a Markdown table goes as a monospace block, its columns lined up, since Telegram has no tables (#179)", () => {
  const html = telegramHtml(
    [
      "Status:",
      "| **Aspek** | **Status** |",
      "|---|---|",
      "| **Factory** | Nakara (`nakara`) |",
      "| **Budget** | $0,45 < $50 |",
      "",
      "Done.",
    ].join("\n"),
  );
  assert.equal(
    html,
    [
      "Status:",
      "<pre>Aspek   │ Status",
      "────────┼───────────────",
      "Factory │ Nakara (nakara)",
      "Budget  │ $0,45 &lt; $50</pre>",
      "",
      "Done.",
    ].join("\n"),
  );
});

test("a photo with a caption attaches its largest size to the question; a photo alone asks titled by it; a voice note is not supported (#182)", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-tg-files-"));
  const { store, calls, bridge } = setup({ NAKARA_DATA_DIR: dataDir });
  const asked: string[] = [];
  const api = bridge.api;
  bridge.api = async (method, body) => {
    if (method === "getFile") {
      asked.push(String(body.file_id));
      return { file_path: "photos/file_1.jpg" };
    }
    return api(method, body);
  };
  bridge.download = async (path) => {
    assert.equal(path, "photos/file_1.jpg");
    return JPEG;
  };
  const photo = (caption?: string) => ({
    update_id: 1,
    message: {
      message_id: 7,
      chat: { id: 42 },
      photo: [
        { file_id: "small", file_size: 10 },
        { file_id: "large", file_size: 40 },
      ],
      ...(caption ? { caption } : {}),
    },
  });
  await bridge.handle(photo("explain this?"));
  assert.deepEqual(asked, ["large"]);
  const [first] = conversations(store);
  assert.equal(first?.said[0], "explain this?");
  const files = store.repos.conversationFiles.ofConversation(first?.id ?? 0);
  assert.deepEqual(
    files.map((f) => [f.name, f.kind, f.source]),
    [["photo-7.jpg", "image", "telegram"]],
  );
  // A photo alone goes on in the same Conversation.
  await bridge.handle(photo());
  assert.equal(conversations(store).length, 1);
  assert.equal(
    store.repos.conversationFiles.ofConversation(first?.id ?? 0).length,
    2,
  );

  await bridge.handle({
    update_id: 2,
    message: { message_id: 8, chat: { id: 42 }, voice: {} },
  });
  assert.match(
    String(calls.at(-1)?.[1].text),
    /Voice notes, video and audio are not supported/,
  );
  assert.equal(conversations(store).length, 1);
});

test("a document Telegram will not serve or Nakara refuses is said by name and reason; the caption still asks (#182)", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-tg-files-"));
  const { store, calls, bridge } = setup({ NAKARA_DATA_DIR: dataDir });
  const api = bridge.api;
  bridge.api = async (method, body) =>
    method === "getFile" ? { file_path: "docs/a.pdf" } : api(method, body);
  bridge.download = async () => new TextEncoder().encode("%PDF-1.7");
  await bridge.handle({
    update_id: 1,
    message: {
      message_id: 7,
      chat: { id: 42 },
      caption: "what does this say?",
      document: { file_id: "d", file_name: "design.pdf", file_size: 9 },
    },
  });
  assert.ok(
    calls.some(([, b]) =>
      /Not attached:\n• design\.pdf: PDFs are not supported yet/.test(
        String(b.text),
      ),
    ),
  );
  assert.equal(conversations(store)[0]?.said[0], "what does this say?");
  await bridge.handle({
    update_id: 2,
    message: {
      message_id: 9,
      chat: { id: 42 },
      document: {
        file_id: "e",
        file_name: "huge.log",
        file_size: 30 * 1024 * 1024,
      },
    },
  });
  assert.match(
    String(calls.at(-1)?.[1].text),
    /huge\.log: it is larger than 10 MB/,
  );
});

test("/inbox, /prs, /status #id and /report answer from data in the chat: no Conversation, even right after one (#181)", async () => {
  const { store, calls, bridge, item } = setup();
  store.addApproval(item.id, "spec", "Approve the login spec?", null);
  await bridge.handle(msg("/inbox"));
  assert.equal(conversations(store).length, 0);
  const last = () => calls.filter(([m]) => m === "sendMessage").at(-1)?.[1];
  assert.match(String(last()?.text), /Needs you \(1\)/);
  assert.match(String(last()?.text), /Approve the login spec\?/);
  assert.equal(last()?.parse_mode, "HTML");

  // Right after a Conversation, a command still answers from data.
  await bridge.handle(msg("What is open?"));
  await bridge.handle(msg(`/status #${item.id}`));
  assert.deepEqual(conversations(store)[0]?.said, ["What is open?"]);
  assert.match(String(last()?.text), /Add login/);
  await bridge.handle(msg("/prs"));
  assert.match(
    String(last()?.text),
    /No repository|pull requests|not read yet/,
  );
  await bridge.handle(msg("/report"));
  assert.match(String(last()?.text), /Report/);
  assert.equal(conversations(store).length, 1);
});

test("/approve, /answer and /stop act from the chat through the Inbox's path (#181)", async () => {
  const { store, calls, bridge, item } = setup();
  const spec = store.addApproval(item.id, "spec", "Approve?", null);
  await bridge.handle(msg(`/approve #${item.id}`));
  assert.equal(store.approval(spec)?.status, "approved");
  const last = () => calls.filter(([m]) => m === "sendMessage").at(-1)?.[1];
  assert.match(String(last()?.text), /Approved the spec of/);
  const question = store.addApproval(item.id, "question", "Which repo?", null);
  await bridge.handle(msg(`/answer #${item.id} the sandbox`));
  assert.equal(store.approval(question)?.answer, "the sandbox");
  assert.equal(conversations(store).length, 0);
});

test("on start the bot sets its command menu, every command the chat answers (#181)", async (t) => {
  const { calls, bridge } = setup();
  t.after(() => bridge.stop());
  bridge.start();
  await new Promise((r) => setImmediate(r));
  const menu = calls.find(([m]) => m === "setMyCommands")?.[1];
  const names = (
    (menu?.commands ?? []) as { command: string; description: string }[]
  ).map((c) => c.command);
  for (const name of [
    "inbox",
    "prs",
    "status",
    "report",
    "approve",
    "answer",
    "changes",
    "stop",
    "work",
    "new",
  ])
    assert.ok(names.includes(name), name);
});

/** Ask from the chat, end the turn, and archive its Conversation. */
async function archivedTalk(s: ReturnType<typeof setup>, text: string) {
  await s.bridge.handle(msg(`/new ${text}`));
  const standing = 100 + s.calls.length - 1;
  const id = conversationIds(s.store).at(-1) ?? 0;
  const [turn] = s.store.repos.runs.conversationTurns(id);
  assert.ok(turn);
  s.store.repos.runs.finishRun(turn.id, {
    status: "succeeded",
    result: "ok",
    error: null,
    cost_usd: 0,
    num_turns: 1,
    duration_ms: 1,
    session_id: null,
    log_path: null,
  });
  const answer = () =>
    s.store.repos.conversations.addMessage(id, {
      author: "foreman",
      factoryId: turn.factory_id,
      runId: turn.id,
      body: `Answer to ${text}`,
    });
  s.store.repos.conversations.archive(id);
  return { id, standing, answer };
}

const conversationIds = (store: Store) =>
  (
    store.db.prepare("SELECT id FROM conversations ORDER BY id").all() as {
      id: number;
    }[]
  ).map((r) => r.id);

const remove = ({ registry, store }: ReturnType<typeof setup>, id: number) => {
  const now = store.repos.conversations.conversation(id);
  return deleteConversation(registry, id, {
    lastMessageId: now?.last_message_id ?? 0,
    archivedAt: now?.archived_at ?? "",
  });
};

test("a Conversation deleted while a reply's photo downloads keeps none of it, and takes none that a message has (#237)", async () => {
  const s = setup();
  const { id, standing } = await archivedTalk(s, "What is open?");
  const { workDir } = s.registry.config;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Another message has this one; nothing may take it.
  const other = await storePending(s.store, workDir, {
    name: "kept.png",
    bytes: png,
    source: "telegram",
  });
  assert.ok("id" in other);
  s.registry.conversations.start(null, "Look", undefined, [other]);
  const { api } = s.bridge;
  s.bridge.api = async (method, ...rest) =>
    method === "getFile" ? { file_path: "photos/1.png" } : api(method, ...rest);
  // Held open across the delete.
  let downloads = 0;
  s.bridge.download = async () => {
    downloads++;
    assert.deepEqual(await remove(s, id), { ok: true });
    return png;
  };
  const update = msg("And this?", 42, standing);
  await s.bridge.handle({
    ...update,
    message: { ...update.message, photo: [{ file_id: "P1", file_size: 8 }] },
  });
  assert.equal(downloads, 1);
  assert.equal(s.calls.at(-1)?.[1].text, DELETED);
  assert.deepEqual(
    s.store.db
      .prepare("SELECT id FROM conversation_files")
      .all()
      .map((r) => r.id),
    [other.id],
  );
  assert.deepEqual(readdirSync(filesDir(workDir)), [`${other.id}-kept.png`]);
});

const DELETED =
  "This Conversation was deleted in Nakara. Ask again to start a new one.";

test("a reply to an answer of a deleted Conversation is told so, and starts nothing; a plain message starts anew (#237, V21)", async () => {
  const s = setup();
  const { id, standing } = await archivedTalk(s, "What is open?");
  assert.deepEqual(await remove(s, id), { ok: true });
  s.calls.length = 0;
  const update = msg("And stuck?", 42, standing);
  await s.bridge.handle({
    ...update,
    message: { ...update.message, photo: [{ file_id: "P1", file_size: 6 }] },
  });
  // No getFile: the photo is not even fetched.
  assert.deepEqual(
    s.calls.map(([method, body]) => [method, body.text]),
    [["sendMessage", DELETED]],
  );
  for (const table of ["conversations", "conversation_files", "runs"])
    assert.equal(
      s.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n,
      0,
      table,
    );
  await s.bridge.handle(msg("Something else"));
  assert.equal(conversationIds(s.store).length, 1);
});

test("a delete while the chat is being told something writes nothing of it back (#237, V22)", async () => {
  const s = setup();
  const a = await archivedTalk(s, "A");
  const b = await archivedTalk(s, "B");
  const { api } = s.bridge;
  /** Run `meanwhile` during the next call to Telegram. */
  const during = (meanwhile: () => Promise<unknown>) => {
    s.bridge.api = async (...args) => {
      s.bridge.api = api;
      await meanwhile();
      return api(...args);
    };
  };
  const bound = () =>
    Object.keys(JSON.parse(s.store.getKv("tg:conversations") ?? "{}"));
  const links = (id: number) =>
    s.store.repos.kv.kvKeysWithField("tg:m:", "conversation", id);

  // B goes while A's answer is delivered.
  a.answer();
  during(() => remove(s, b.id));
  await s.bridge.flush();
  assert.deepEqual(bound(), [String(a.id)]);
  assert.deepEqual(links(b.id), []);
  assert.equal(s.store.getKv(`tg:answer:${b.id}`), undefined);

  // A goes while its own next answer is delivered: a second one is not sent,
  // and a reply to the one that arrived is told of the delete.
  a.answer();
  a.answer();
  s.calls.length = 0;
  during(() => remove(s, a.id));
  await s.bridge.flush();
  assert.deepEqual(
    s.calls.map(([method]) => method),
    ["sendMessage"],
  );
  assert.deepEqual(bound(), []);
  assert.deepEqual(links(a.id), []);
  assert.equal(s.store.getKv(`tg:answer:${a.id}`), undefined);
  const delivered = s.store.repos.kv
    .kvKeysWithValue("tg:m:", '{"deleted":true}')
    .map((key) => Number(key.slice("tg:m:".length)));
  await s.bridge.handle(msg("Thanks", 42, Math.max(...delivered)));
  assert.equal(s.calls.at(-1)?.[1].text, DELETED);

  // C goes while the message that stands for its answer is sent.
  during(async () => {
    const id = conversationIds(s.store).at(-1) ?? 0;
    const [turn] = s.store.repos.runs.conversationTurns(id);
    s.registry.default.stopRun(turn?.id ?? 0);
    s.store.repos.conversations.archive(id);
    assert.deepEqual(await remove(s, id), { ok: true });
  });
  await s.bridge.handle(msg("C"));
  assert.deepEqual(conversationIds(s.store), []);
  assert.deepEqual(bound(), []);
  assert.deepEqual(s.store.repos.kv.kvKeys("tg:answer:"), []);
  assert.equal(s.store.getKv("tg:last") ?? "", "");
});
