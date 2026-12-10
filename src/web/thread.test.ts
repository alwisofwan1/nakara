import assert from "node:assert/strict";
import { test } from "node:test";
import { type Run, Store, type WorkItem } from "../db.ts";
import type { AgentType } from "../domain/policy.ts";
import { readItem } from "./item-detail.ts";
import { readActivity } from "./items.ts";
import { SHOWN_AGENTS, threadSummary, withThreads } from "./thread.ts";

function addRun(store: Store, item: WorkItem, agent: string, type: AgentType) {
  const run = store.createRun({
    item_id: item.id,
    role: type === "FOREMAN" ? "foreman" : "agent",
    agent,
    agent_type: type,
    harness: "claude",
    model: null,
    session_id: null,
    input: "",
    status: "running",
  });
  store.finishRun(run.id, {
    status: "succeeded",
    result: null,
    error: null,
    cost_usd: 0,
    num_turns: null,
    duration_ms: 1000,
    session_id: null,
    log_path: null,
    review_verdict: null,
  });
  return store.runById(run.id) as Run;
}

const summaryOf = (store: Store, item: WorkItem) =>
  threadSummary(
    // biome-ignore lint/style/noNonNullAssertion: The item exists.
    store.item(item.id)!,
    store.runs(item.id),
    store.approvals(item.id),
    store.messages(item.id),
  );

test("a manual request: You posted it, nothing replied yet", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const item = store.createItem({
    title: "Add a health check",
    request: "\n\n  Add /healthz  \nIt returns 200.",
    source: "manual",
  });
  const summary = summaryOf(store, item);
  assert.equal(summary.poster, "You");
  assert.equal(summary.automation, null);
  assert.equal(summary.requestLine, "Add /healthz");
  assert.equal(summary.repo, null);
  assert.equal(summary.pr, null);
  assert.deepEqual(summary.agents, []);
  assert.equal(summary.replies, 0);
  assert.equal(summary.lastReplyAt, null);
  assert.equal(summary.createdAt, item.created_at);
  store.db.close();
});

test("an automation's item is posted by Schedule and names its automation", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const item = store.createItem({
    title: "Weekly health check",
    request: "Check the dependencies.",
    source: "schedule",
    automation: "weekly-health",
  });
  const summary = summaryOf(store, item);
  assert.equal(summary.poster, "Schedule");
  assert.equal(summary.automation, "weekly-health");
  store.db.close();
});

test("a requester's long request is cut to one line of 140 characters", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const item = store.createItem({
    title: "Long",
    request: `${"x".repeat(200)}\nsecond line`,
    source: "github",
    requester: "alwi",
    repo: "acme/app",
  });
  const summary = summaryOf(store, item);
  assert.equal(summary.poster, "alwi");
  assert.equal(summary.repo, "acme/app");
  assert.equal(summary.requestLine.length, 140);
  assert.ok(summary.requestLine.endsWith("…"));
  store.db.close();
});

test("agents are distinct, latest first, at most four; foreman turns are not agents", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const item = store.createItem({
    title: "Busy",
    request: "r",
    source: "manual",
  });
  for (const [name, type] of [
    ["foreman", "FOREMAN"],
    ["triage", "TRIAGE"],
    ["spec", "SPEC"],
    ["implement", "IMPLEMENT"],
    ["review", "REVIEW"],
    ["implement", "IMPLEMENT"],
    ["verify", "VERIFY"],
  ] as const)
    addRun(store, item, name, type);
  const { agents } = summaryOf(store, item);
  assert.equal(agents.length, SHOWN_AGENTS);
  assert.deepEqual(
    agents.map((a) => a.name),
    ["verify", "implement", "review", "spec"],
  );
  assert.deepEqual(agents[0], { name: "verify", type: "VERIFY" });
  store.db.close();
});

test("a merged PR carries its number and state", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const item = store.createItem({
    title: "PR",
    request: "r",
    source: "manual",
  });
  store.updateItem(item.id, {
    pr_url: "https://github.com/acme/app/pull/14",
    pr_merged: 1,
  });
  assert.deepEqual(summaryOf(store, item).pr, {
    label: "#14",
    url: "https://github.com/acme/app/pull/14",
    merged: true,
  });
  store.db.close();
});

test("replies and the last reply are what the item page's conversation shows after the request", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const item = store.createItem({
    title: "Talk",
    request: "r",
    source: "manual",
  });
  addRun(store, item, "triage", "TRIAGE");
  store.addMessage(item.id, "human", "Also the docs");
  store.addMessage(item.id, "factory", "Noted");
  const summary = summaryOf(store, item);
  // biome-ignore lint/style/noNonNullAssertion: The item exists.
  const page = readItem(store, item.id)!.conversation;
  assert.equal(summary.replies, page.length - 1);
  assert.equal(summary.replies, 3);
  assert.equal(summary.lastReplyAt, page.at(-1)?.at);
  store.db.close();
});

test("the Activity list carries a summary on every item and keeps its other fields", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  store.createItem({ title: "One", request: "r", source: "manual" });
  store.createItem({ title: "Two", request: "r", source: "manual" });
  const activity = readActivity(store);
  const listed = withThreads(store, activity);
  assert.equal(listed.items.length, activity.items.length);
  for (const [index, item] of listed.items.entries()) {
    const { thread, ...view } = item;
    assert.deepEqual(view, activity.items[index]);
    assert.equal(thread.poster, "You");
  }
  assert.deepEqual(listed.summary, activity.summary);
  store.db.close();
});
