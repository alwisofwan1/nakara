import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { chatBody } from "../intake/chat-answers.ts";
import { GithubPoller } from "../intake/github.ts";
import type { StoredAction } from "../mcp/offered-actions.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { createApp } from "./test-support.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-offered-actions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = loadConfig({ NAKARA_DATA_DIR: dir });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const registry = new FactoryRegistry(store, config);
  registry.pump = async () => {};
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    "token",
  );
  const conversations = store.repos.conversations;
  const factoryId = store.repos.factories.defaultFactory().id;
  const talk = conversations.start(factoryId, "Clean up").conversation;
  const other = (title: string, archived: boolean) => {
    const { id } = conversations.start(factoryId, title).conversation;
    if (archived) conversations.archive(id);
    // biome-ignore lint/style/noNonNullAssertion: Started just above.
    const c = conversations.conversation(id)!;
    return {
      id,
      title,
      lastMessageId: c.last_message_id,
      archivedAt: c.archived_at,
    };
  };
  const answer = (actions: StoredAction[]) => {
    const turn = store.repos.runs.createConversationTurn({
      conversation_id: talk.id,
      factory_id: factoryId,
      agent: "foreman",
      harness: "claude",
      model: null,
      input: "",
      session_id: null,
    });
    store.repos.runs.finishRun(turn.id, {
      status: "succeeded",
      result: "ok",
      error: null,
      cost_usd: 0,
      num_turns: 1,
      duration_ms: 1,
      session_id: null,
      log_path: null,
    });
    return conversations.addMessage(talk.id, {
      author: "foreman",
      factoryId,
      runId: turn.id,
      body: "Here is what I would do.",
      meta: { actions },
    }).id;
  };
  const press = async (message: number, index = 0, conversation = talk.id) => {
    const response = await app.request(
      `/api/conversations/${conversation}/messages/${message}/actions/${index}`,
      { method: "POST", headers: { "content-type": "application/json" } },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } } as HttpBindings,
    );
    // biome-ignore lint/suspicious/noExplicitAny: JSON read field by field.
    return { status: response.status, body: (await response.json()) as any };
  };
  return {
    store,
    registry,
    conversations,
    talk,
    other,
    answer,
    press,
    factoryId,
  };
}

test("pressing an action does it once, and the Conversation says so", async (t) => {
  const f = fixture(t);
  const a = f.other("Hi", false);
  const b = f.other("Hello", false);
  const message = f.answer([
    {
      kind: "archive_conversations",
      conversations: [a, b],
      reason: "Greetings",
    },
  ]);
  assert.equal(f.conversations.conversation(a.id)?.archived_at, null);
  const done = await f.press(message);
  assert.equal(done.status, 200);
  assert.equal(done.body.message.body, "Archived 2 Conversations.");
  assert.deepEqual(done.body.message.meta, { action: { message, index: 0 } });
  assert.ok(f.conversations.conversation(a.id)?.archived_at);
  const again = await f.press(message);
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /already done/);
});

test("a delete removes what the card showed and keeps one that changed since", async (t) => {
  const f = fixture(t);
  const old = f.other("Old", true);
  const changed = f.other("Changed", true);
  const message = f.answer([
    {
      kind: "delete_conversations",
      conversations: [old, changed],
      reason: "Unused",
    },
  ]);
  f.conversations.addMessage(changed.id, { author: "operator", body: "Wait" });
  const [first, second] = await Promise.all([
    f.press(message),
    f.press(message),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal(f.conversations.conversation(old.id), undefined);
  assert.ok(f.conversations.conversation(changed.id));
  const line = f.conversations.messages(f.talk.id).at(-1)?.body ?? "";
  assert.match(line, /^Deleted 1 Conversation permanently\. Kept c#\d+:/);
});

test("a refused action says why, leaves no line, and can be pressed again", async (t) => {
  const f = fixture(t);
  const item = f.store.createItem({
    title: "Fix",
    request: "Fix it",
    source: "manual",
  });
  const named = { id: item.id, title: item.title };
  const message = f.answer([
    { kind: "stop", item: named, reason: "Stuck" },
    {
      kind: "message_work_item",
      item: named,
      message: "Go on with option A.",
      reason: "Unblocks it",
    },
    { kind: "cancel", item: named, reason: "Not needed" },
  ]);
  const before = f.conversations.messages(f.talk.id).length;
  assert.equal((await f.press(message, 0)).status, 409);
  assert.match((await f.press(message, 0)).body.error.message, /Nothing runs/);
  assert.equal(f.conversations.messages(f.talk.id).length, before);
  assert.equal((await f.press(message, 1)).status, 200);
  assert.ok(
    f.store.messages(item.id).some((m) => m.body === "Go on with option A."),
  );
  assert.equal((await f.press(message, 2)).status, 200);
  assert.equal(f.store.item(item.id)?.stage, "cancelled");
});

test("only an answer's own actions can be pressed, in its own Conversation", async (t) => {
  const f = fixture(t);
  const a = f.other("Hi", false);
  const message = f.answer([
    { kind: "archive_conversations", conversations: [a], reason: "Greeting" },
  ]);
  assert.equal((await f.press(message, 1)).status, 404);
  assert.equal((await f.press(message, 0, a.id)).status, 404);
  // The Operator's own message carries none, whatever its meta says.
  const forged = f.conversations.addMessage(f.talk.id, {
    author: "operator",
    body: "x",
    meta: {
      actions: [
        { kind: "archive_conversations", conversations: [a], reason: "x" },
      ],
    },
  });
  assert.equal((await f.press(forged.id)).status, 404);
  assert.equal(f.conversations.conversation(a.id)?.archived_at, null);
});

test("a chat says where the actions are decided", () => {
  const meta = JSON.stringify({
    actions: [{ kind: "retry", item: { id: 1, title: "x" }, reason: "r" }],
  });
  assert.equal(
    chatBody({ conversation_id: 7, body: "Retry it.", meta }, "https://n.test"),
    "Retry it.\n\nOffered: 1 action. Look and decide in Nakara: https://n.test/c/7",
  );
  assert.equal(chatBody({ conversation_id: 7, body: "Hi", meta: null }), "Hi");
});
