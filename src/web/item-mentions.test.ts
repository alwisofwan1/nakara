import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { GithubPoller } from "../intake/github.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { createApp } from "./test-support.ts";

// @agent in a Work Item thread (#150): a mention of one of the factory's
// agents wakes the Foreman with an operator_mention Event; a name that is no
// agent here gets a note and starts nothing; and a mention Policy would
// refuse now is refused at once, with its reason, and starts nothing.

const bindings = () =>
  ({ incoming: { socket: { remoteAddress: "127.0.0.1" } } }) as HttpBindings;

async function fixture() {
  const config = loadConfig({
    NAKARA_BACKUP_DIR: join(tmpdir(), `nakara-mentions-${process.pid}`),
  });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "ledger",
    name: "Ledger",
    definition_dir: "/tmp/ledger",
  });
  const registry = new FactoryRegistry(store, config);
  registry.pump = async () => {};
  for (const f of registry.factories) f.pump = async () => {};
  assert.ok((await registry.default.reloadDefinition()).ok);
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    "token",
  );
  const item = store.createItem({
    title: "Null case",
    request: "r",
    source: "manual",
  });
  store.markEventsProcessed(store.pendingEvents(item.id).map((e) => e.id));
  const send = async (message: string) =>
    (
      await app.request(
        `/api/items/${item.id}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message }),
        },
        bindings(),
      )
    ).status;
  const events = () =>
    store
      .pendingEvents(item.id)
      .map((e) => ({ kind: e.kind, ...JSON.parse(e.payload) }));
  const said = () =>
    store
      .messages(item.id)
      .filter((m) => m.author === "factory")
      .map((m) => m.body);
  // A reply from Slack or Telegram, as their intakes send it.
  const chat = (message: string) =>
    registry.default.sendMessage(item.id, message, { via: "chat" });
  return { store, item, send, chat, events, said };
}

test("@agent wakes the Foreman with an operator_mention Event, not a plain message", async () => {
  const f = await fixture();
  assert.equal(await f.send("@review re-check the null case"), 202);
  assert.deepEqual(f.events(), [
    {
      kind: "operator_mention",
      agent: "review",
      message: "@review re-check the null case",
    },
  ]);
  assert.equal(
    f.store.messages(f.item.id).at(-1)?.body,
    "@review re-check the null case",
  );
  // No mention, or the Foreman's own name: a message, as before.
  f.store.markEventsProcessed(
    f.store.pendingEvents(f.item.id).map((e) => e.id),
  );
  assert.equal(await f.send("@foreman how is it going? ask me at a@b.co"), 202);
  assert.deepEqual(
    f.events().map((e) => e.kind),
    ["human_message"],
  );
});

test("a name that is no agent here, or a factory, gets a note and starts nothing", async () => {
  const f = await fixture();
  assert.equal(await f.send("@nobody look at this"), 202);
  assert.equal(await f.send("@ledger can you help?"), 202);
  assert.deepEqual(f.events(), []);
  assert.deepEqual(f.said(), [
    "There is no agent named @nobody in default. Agents here: @implement, @review, @spec, @triage.",
    "Agents of other factories don't answer here. Ask @ledger from Home or a conversation.",
  ]);
  // A real agent beside an unknown name still goes to the Foreman.
  assert.equal(await f.send("@review and @nobody"), 202);
  assert.deepEqual(
    f.events().map((e) => [e.kind, e.agent]),
    [["operator_mention", "review"]],
  );
});

test("at the run limit a mention is refused at once with its reason, and starts nothing", async () => {
  const f = await fixture();
  f.store.updateItem(f.item.id, { run_count: f.item.max_runs });
  assert.equal(await f.send("@review again please"), 202);
  assert.deepEqual(f.events(), []);
  const [note] = f.said();
  assert.match(note ?? "", /^@review can't run now: .*run limit/i);
});

test("from Slack or Telegram, a tagged person never stops a reply: it reaches the Foreman, with no note; an @agent still routes", async () => {
  const f = await fixture();
  f.chat("@alice can you check the footer?");
  f.chat("<@U0123ABCD> see above");
  f.chat("@ledger knows this");
  assert.deepEqual(f.said(), []);
  assert.deepEqual(
    f.events().map((e) => [e.kind, e.message]),
    [
      ["human_message", "@alice can you check the footer?"],
      ["human_message", "<@U0123ABCD> see above"],
      ["human_message", "@ledger knows this"],
    ],
  );
  f.chat("@review and @alice, re-check");
  assert.deepEqual(f.said(), []);
  assert.deepEqual(f.events().at(-1), {
    kind: "operator_mention",
    agent: "review",
    message: "@review and @alice, re-check",
  });
});
