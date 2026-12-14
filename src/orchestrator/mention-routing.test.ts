import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { Factory } from "./factory.ts";

// @agent in a Work Item thread (#150), end to end with a fake Foreman: the
// mention wakes it, it routes the mention, and Policy decides; the thread
// shows the routed action with the item's runs and spend, or the refusal.

/** A fake claude Foreman that routes the mention: it records a dispatch of `review`. */
const foreman = (actionsLog: string) => `#!${process.execPath}
const fs = require("node:fs");
fs.readFileSync(0);
const args = process.argv;
const config = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
const actions = config.mcpServers.nakara.env.NAKARA_ACTIONS;
const action = { type: "dispatch_agent", agent: "review", agentType: "REVIEW", brief: "The Operator asks: re-check the null case." };
fs.appendFileSync(actions, JSON.stringify({ action, accepted: true }) + "\\n");
fs.appendFileSync(${JSON.stringify(actionsLog)}, "turn\\n");
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Routed.", session_id: "f-1", total_cost_usd: 0.01, num_turns: 1 }));
`;

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "nakara-mention-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // The fake Foreman runs on the host: no sandbox in the test.
  process.env.NAKARA_ALLOW_HOST_FOREMAN = "1";
  t.after(() => delete process.env.NAKARA_ALLOW_HOST_FOREMAN);
  const bin = join(dir, "claude");
  const turns = join(dir, "turns.log");
  await writeFile(bin, foreman(turns), { mode: 0o755 });
  const store = new Store(":memory:", { defaultBudgetUsd: 10 });
  t.after(() => store.db.close());
  const factory = new Factory(
    store,
    loadConfig({
      NAKARA_GITHUB_MIRROR: "false",
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: bin,
    }),
  );
  factory.pump = async () => {};
  assert.ok((await factory.reloadDefinition()).ok);
  assert.ok(factory.definition);
  // No repository to clone for the turn's workspace.
  factory.definition.factory.repositories = [];
  const item = store.createItem({
    title: "Null case",
    request: "Handle null.",
    source: "manual",
  });
  // A PR to review, under review already once of a limit of two.
  store.updateItem(item.id, {
    stage: "reviewing",
    pr_url: "https://github.com/acme/widgets/pull/9",
    review_count: 1,
    max_reviews: 2,
  });
  store.markEventsProcessed(store.pendingEvents(item.id).map((e) => e.id));
  const reviews = () =>
    store
      .runs(item.id)
      .filter((r) => r.role === "agent" && r.agent === "review");
  const notes = () =>
    store.messages(item.id).filter((m) => m.author === "factory");
  return { store, factory, item, reviews, notes };
}

test("@review re-check leads to exactly one review Run through Policy, and the thread shows it routed", async (t) => {
  const { store, factory, item, reviews, notes } = await fixture(t);
  factory.sendMessage(item.id, "@review re-check the null case");
  await factory.foremanTurn(item.id);

  assert.equal(reviews().length, 1);
  assert.equal(reviews()[0]?.status, "queued");
  const routed = notes().find((m) => m.body.startsWith("Routed to @review"));
  assert.ok(routed, "the thread shows the routed action");
  const after = store.item(item.id);
  assert.deepEqual(JSON.parse(routed.meta ?? "{}").routed, {
    agent: "review",
    action: "dispatch_agent",
    runs: { used: after?.run_count, max: after?.max_runs },
    budget: { usedUsd: after?.cost_usd, limitUsd: 10 },
  });
  // Handled once.
  assert.deepEqual(store.pendingEvents(item.id), []);
});

test("when Policy refuses what the Foreman routes, the thread says why and no Run starts", async (t) => {
  const { store, factory, item, reviews, notes } = await fixture(t);
  // Review used up: the pre-check passes (it is no spending limit), Policy refuses the dispatch.
  store.updateItem(item.id, { review_count: 2 });
  factory.sendMessage(item.id, "@review once more");
  await factory.foremanTurn(item.id);

  assert.equal(reviews().length, 0);
  const refused = notes().find((m) => m.body.startsWith("Policy refused"));
  assert.match(
    refused?.body ?? "",
    /^Policy refused routing to @review: Review already ran 2 time/,
  );
});
