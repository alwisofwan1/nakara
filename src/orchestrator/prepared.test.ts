import assert from "node:assert/strict";
import { test } from "node:test";

import { Store } from "../db.ts";
import type { Definition } from "../definition/load.ts";
import { keepPlan, reportSetup } from "./prepared.ts";

test("a failed setup is told on the Work Item once per repository", (t) => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const item = store.createItem({ title: "T", request: "R", source: "manual" });
  const failure = (slug: string) => ({
    slug,
    command: "uv sync",
    error: "uv: command not found",
  });
  reportSetup(store, item.id, { setupFailures: [] });
  assert.equal(store.messages(item.id).length, 0);
  reportSetup(store, item.id, { setupFailures: [failure("o/a")] });
  reportSetup(store, item.id, {
    setupFailures: [failure("o/a"), failure("o/b")],
  });
  const bodies = store.messages(item.id).map((m) => m.body);
  assert.equal(bodies.length, 2);
  assert.match(bodies[0] ?? "", /Setup of o\/a failed.*`uv sync`: uv: comm/s);
  assert.match(bodies[1] ?? "", /Setup of o\/b failed/);
});

test("keeping the plan leaves a branch settled meanwhile alone", (t) => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const { id } = store.createItem({
    title: "T",
    request: "R",
    source: "manual",
  });
  const def = (...names: string[]) =>
    ({
      factory: { repositories: names.map((name) => ({ owner: "o", name })) },
    }) as unknown as Definition;
  const plan = JSON.parse(keepPlan(store, id, def("a")) ?? "");
  const work = { repo: "o/a", branch: "x" };
  store.updateItem(id, { repository_plan: JSON.stringify({ ...plan, work }) });
  const next = JSON.parse(keepPlan(store, id, def("a", "b")) ?? "");
  assert.deepEqual(next.work, work);
  assert.equal(next.repositories.length, 2);
  assert.equal(store.item(id)?.repository_plan, JSON.stringify(next));
});
