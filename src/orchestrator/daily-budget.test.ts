import assert from "node:assert/strict";
import { test } from "node:test";

import { Store, stubFactorySeed } from "../db.ts";
import { dailyBudgetHold, utcDay } from "../domain/policy.ts";
import { dailyBudgetHeld, dailySpend } from "./daily-budget.ts";

const NOON = new Date("2026-12-08T12:00:00Z");

test("the UTC day starts at 00:00 UTC and resets at the next one", () => {
  assert.deepEqual(utcDay(NOON), {
    start: "2026-12-08T00:00:00.000Z",
    resetsAt: "2026-12-09T00:00:00.000Z",
  });
  assert.deepEqual(utcDay(new Date("2026-12-31T23:59:59.999Z")), {
    start: "2026-12-31T00:00:00.000Z",
    resetsAt: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(
    utcDay(new Date("2026-12-09T00:00:00Z")).start,
    "2026-12-09T00:00:00.000Z",
  );
});

test("the Daily Budget holds at and above its cap, never without one", () => {
  assert.equal(dailyBudgetHold(4.99, 5, NOON), null);
  assert.deepEqual(dailyBudgetHold(5, 5, NOON), {
    spentUsd: 5,
    capUsd: 5,
    resetsAt: "2026-12-09T00:00:00.000Z",
  });
  assert.equal(dailyBudgetHold(7, 5, NOON)?.spentUsd, 7);
  assert.equal(dailyBudgetHold(1_000, null, NOON), null);
});

/** A store with two factories and one item each; `ended` adds a run of `item` that cost `usd` and ended at `at`. */
function setup(options: { defaultDailyBudgetUsd?: number | null } = {}) {
  const store = new Store(":memory:", { defaultBudgetUsd: 15, ...options });
  const first = store.repos.factories.defaultFactory();
  const second = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "second",
    name: "Second",
    definition_dir: "/tmp/second",
  });
  const item = (factoryId: number) =>
    store.createItem({ title: "W", request: "", source: "manual", factoryId })
      .id;
  const items = { first: item(first.id), second: item(second.id) };
  const ended = (itemId: number, usd: number, at: string | null) => {
    const run = store.createRun({
      item_id: itemId,
      role: "agent",
      agent: "implement",
      agent_type: "IMPLEMENT",
      harness: "claude",
      model: null,
      session_id: null,
      input: "",
      status: at ? "succeeded" : "running",
    });
    store.db
      .prepare("UPDATE runs SET cost_usd = ?, ended_at = ? WHERE id = ?")
      .run(usd, at, run.id);
  };
  return { store, first: first.id, second: second.id, items, ended };
}

test("today's spend sums the factory's runs that ended since 00:00 UTC, failed ones included", (t) => {
  const { store, first, second, items, ended } = setup();
  t.after(() => store.close());
  ended(items.second, 2, "2026-12-08T00:00:00.000Z");
  ended(items.second, 1.5, "2026-12-08T11:59:00.000Z");
  // Yesterday, still running, and another factory's do not count.
  ended(items.second, 9, "2026-12-07T23:59:59.999Z");
  ended(items.second, 9, null);
  ended(items.first, 9, "2026-12-08T10:00:00.000Z");
  assert.equal(store.repos.runs.spentSince(second, utcDay(NOON).start), 3.5);
  assert.equal(store.repos.runs.spentSince(first, utcDay(NOON).start), 9);
  // A factory without runs today spent nothing.
  assert.equal(
    store.repos.runs.spentSince(second, "2026-12-09T00:00:00.000Z"),
    0,
  );
});

test("a saved Daily Budget wins, 0 is no cap, and null returns to NAKARA_DAILY_BUDGET_USD", (t) => {
  const { store, second } = setup({ defaultDailyBudgetUsd: 20 });
  t.after(() => store.close());
  const settings = store.repos.factorySettings;
  assert.deepEqual(settings.dailyBudget(second), {
    usd: 20,
    saved: null,
    default: 20,
  });
  settings.saveLimits(second, { dailyBudgetUsd: 5 });
  assert.equal(settings.dailyBudget(second).usd, 5);
  // Saving the Daily Budget keeps the other limits as they were.
  assert.equal(settings.settings(second).budgetUsd, 15);
  assert.deepEqual(settings.settings(second).dailyBudget, {
    usd: 5,
    saved: 5,
    default: 20,
  });
  settings.saveLimits(second, { dailyBudgetUsd: 0 });
  assert.deepEqual(settings.dailyBudget(second), {
    usd: null,
    saved: 0,
    default: 20,
  });
  settings.saveLimits(second, { dailyBudgetUsd: null });
  assert.equal(settings.dailyBudget(second).usd, 20);

  // Unset or 0 in the environment is no cap.
  for (const value of [null, 0]) {
    const other = setup({ defaultDailyBudgetUsd: value });
    assert.deepEqual(other.store.repos.factorySettings.dailyBudget(second), {
      usd: null,
      saved: null,
      default: null,
    });
    other.store.close();
  }
});

test("a factory without a cap is never held and its spend is not read for it", (t) => {
  const { store, second, items, ended } = setup();
  t.after(() => store.close());
  ended(items.second, 100, "2026-12-08T01:00:00.000Z");
  const asked: string[] = [];
  const spentSince = store.repos.runs.spentSince.bind(store.repos.runs);
  store.repos.runs.spentSince = (id, since) => {
    asked.push(since);
    return spentSince(id, since);
  };
  assert.equal(dailyBudgetHeld(store, second, NOON), null);
  assert.deepEqual(asked, []);
  // /healthz reads it anyway.
  assert.deepEqual(dailySpend(store, second, NOON), {
    capUsd: null,
    spentUsd: 100,
    hold: null,
  });

  store.repos.factorySettings.saveLimits(second, { dailyBudgetUsd: 50 });
  assert.deepEqual(dailyBudgetHeld(store, second, NOON), {
    spentUsd: 100,
    capUsd: 50,
    resetsAt: "2026-12-09T00:00:00.000Z",
  });
  // The next UTC day starts from nothing.
  assert.equal(
    dailyBudgetHeld(store, second, new Date("2026-12-09T00:00:00Z")),
    null,
  );
});
