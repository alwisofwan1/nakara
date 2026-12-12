import assert from "node:assert/strict";
import { test } from "node:test";

import { Store, stubFactorySeed, type WorkItem } from "../db.ts";
import { readInbox } from "./inbox.ts";
import { readOutcomes } from "./items.ts";
import { readReport } from "./report.ts";

// Wednesday noon UTC: this week began Monday 14 December, last week the 7th.
const NOW = new Date("2026-12-16T12:00:00.000Z");
const PR = "https://github.com/acme/app/pull/14";

/** Two factories: default with a $20 Daily Budget, and harbor with none. */
function fixture() {
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
  });
  const main = store.repos.factories.defaultFactory();
  const harbor = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "harbor",
    name: "Harbor",
    definition_dir: "/tmp/harbor",
  });
  store.repos.factorySettings.saveLimits(main.id, { dailyBudgetUsd: 20 });
  store.repos.factorySettings.saveLimits(harbor.id, { dailyBudgetUsd: 0 });
  const set = (sql: string, ...args: (string | number)[]) =>
    store.db.prepare(sql).run(...args);
  /** A closed Work Item, merged at `mergedAt` or closed unmerged then. */
  const closed = (
    factoryId: number,
    title: string,
    at: string,
    fields: Partial<WorkItem>,
  ) => {
    const item = store.createItem({
      title,
      request: "r",
      source: "manual",
      factoryId,
    });
    store.updateItem(item.id, { stage: "complete", status: "done", ...fields });
    set("UPDATE stage_transitions SET at = ? WHERE item_id = ?", at, item.id);
    if (fields.pr_merged) {
      const event = store.addEvent(item.id, "pr_merged", {});
      set("UPDATE events SET created_at = ? WHERE id = ?", at, event);
    }
    return item;
  };
  // Today: two merged in default, one in harbor.
  closed(main.id, "a", "2026-12-16T08:00:00.000Z", {
    pr_url: PR,
    pr_merged: 1,
    cost_usd: 4,
  });
  closed(main.id, "b", "2026-12-16T09:00:00.000Z", {
    pr_url: PR,
    pr_merged: 1,
    cost_usd: 6,
  });
  closed(harbor.id, "h", "2026-12-16T10:00:00.000Z", {
    pr_url: PR,
    pr_merged: 1,
    cost_usd: 3,
  });
  // Earlier this week, unmerged: its cost counts toward this week's merges.
  closed(main.id, "c", "2026-12-14T10:00:00.000Z", {
    stage: "cancelled",
    cost_usd: 2,
  });
  // Last week: one merged in default.
  closed(main.id, "d", "2026-12-09T10:00:00.000Z", {
    pr_url: PR,
    pr_merged: 1,
    cost_usd: 9,
  });
  // Yesterday's merge is this week's, not today's.
  closed(main.id, "e", "2026-12-15T10:00:00.000Z", {
    pr_url: PR,
    pr_merged: 1,
    cost_usd: 3,
  });

  // Open work: a question for the Operator in each factory, and live runs.
  const asking = store.createItem({
    title: "Which tide source?",
    request: "r",
    source: "manual",
    factoryId: harbor.id,
  });
  store.addApproval(asking.id, "question", "NOAA or UKHO?", null);
  const building = store.createItem({
    title: "Retry imports",
    request: "r",
    source: "manual",
    factoryId: main.id,
  });
  store.addApproval(building.id, "question", "Twice or thrice?", null);
  const live = store.createRun({
    item_id: building.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    session_id: null,
    input: "",
    status: "running",
  });
  // Today's spend: $5.50 in default; a run that ended yesterday does not count.
  const spent = (
    factoryId: number,
    item: number,
    usd: number,
    endedAt: string,
  ) => {
    const run = store.createRun({
      item_id: item,
      role: "agent",
      agent: "review",
      agent_type: "REVIEW",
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
      cost_usd: usd,
      num_turns: null,
      duration_ms: null,
      session_id: null,
      log_path: null,
    });
    set(
      "UPDATE runs SET ended_at = ?, factory_id = ? WHERE id = ?",
      endedAt,
      factoryId,
      run.id,
    );
  };
  spent(main.id, building.id, 5.5, "2026-12-16T07:00:00.000Z");
  spent(main.id, building.id, 1, "2026-12-15T23:00:00.000Z");
  return { store, main, harbor, asking, building, live };
}

test("a factory's report counts today's merges, what waits on the Operator, live runs and today's spend", () => {
  const { store, main, building } = fixture();
  const report = readReport(store, { factoryId: main.id }, NOW);
  assert.equal(report.scope, "factory");
  assert.equal(report.factory, "default");
  assert.equal(report.at, NOW.toISOString());
  assert.deepEqual(report.stats, {
    mergedToday: 2,
    waiting: 1,
    liveRuns: 1,
    spentTodayUsd: 5.5,
    capUsd: 20,
  });
  assert.deepEqual(report.needsYou, [
    {
      itemId: building.id,
      factory: "default",
      title: "Retry imports",
      label: "Asked you a question",
    },
  ]);
  assert.deepEqual(
    report.factories.map((f) => f.slug),
    ["default"],
  );
  store.db.close();
});

test("the all-factories report sums every factory, with a row each and cost per merged PR this week against last", () => {
  const { store, asking, building } = fixture();
  const report = readReport(store, {}, NOW);
  assert.equal(report.scope, "all");
  assert.equal(report.factory, null);
  assert.deepEqual(report.stats, {
    mergedToday: 3,
    waiting: 2,
    liveRuns: 1,
    spentTodayUsd: 5.5,
    // Harbor has no cap, so all factories together have none.
    capUsd: null,
  });
  assert.deepEqual(
    report.needsYou.map((n) => n.itemId).sort(),
    [asking.id, building.id].sort(),
  );
  assert.deepEqual(report.factories, [
    {
      slug: "default",
      name: "Default",
      summary:
        "2 merged today · 1 needs you · 1 running · $5.50 of $20.00 today",
      costPerMergedPr: {
        // (a 4 + b 6 + c 2 + e 3) over 3 merges; last week d alone.
        thisWeekUsd: 5,
        lastWeekUsd: 9,
      },
    },
    {
      slug: "harbor",
      name: "Harbor",
      summary: "1 merged today · 1 needs you · nothing running · $0.00 today",
      costPerMergedPr: { thisWeekUsd: 3, lastWeekUsd: null },
    },
  ]);
  store.db.close();
});

test("the report's numbers match the Inbox and the Activity outcomes for the same data", () => {
  const { store, main } = fixture();
  for (const factoryId of [main.id, undefined]) {
    const report = readReport(store, { factoryId }, NOW);
    const inbox = readInbox(store, { factoryId }, NOW);
    assert.equal(report.stats.waiting, inbox.counts.all);
    assert.deepEqual(
      report.needsYou.map((n) => n.itemId),
      inbox.entries.map((e) => e.itemId),
    );
  }
  // Every closed item of default ended this week or last, so its two weeks,
  // weighted by their merges (3 and 1), are its Activity outcome.
  const week = readReport(store, {}, NOW).factories[0]?.costPerMergedPr;
  assert.equal(
    ((week?.thisWeekUsd ?? 0) * 3 + (week?.lastWeekUsd ?? 0) * 1) / 4,
    readOutcomes(store, main.id).costPerMergedPrUsd,
  );
  store.db.close();
});
