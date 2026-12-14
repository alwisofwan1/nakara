import assert from "node:assert/strict";
import { test } from "node:test";

import { Store, stubFactorySeed } from "../db.ts";
import { LinkRefused } from "./items.ts";

// Linked Work Items (#148): a Work Item waits for at most one other, possibly
// in another factory, and the waits never form a cycle.

function setup() {
  const store = new Store(":memory:", { defaultBudgetUsd: 5 });
  const main = store.repos.factories.defaultFactory();
  const ledger = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "ledger",
    name: "Ledger",
    definition_dir: "/tmp/ledger",
  });
  const items = store.repos.items;
  const make = (title: string, factoryId = main.id, waitsFor?: number) =>
    items.createItem({
      title,
      request: title,
      source: "manual",
      factoryId,
      ...(waitsFor !== undefined && { waitsFor }),
    });
  return { store, items, main, ledger, make };
}

test("a Work Item made to wait for another, in another factory, waits in Intake and is held", () => {
  const { items, ledger, make } = setup();
  const api = make("Ledger API", ledger.id);
  const ui = make("Show the ledger", undefined, api.id);
  assert.equal(ui.waits_for, api.id);
  assert.equal(ui.stage, "intake");
  assert.equal(ui.status, "waiting_human");
  assert.deepEqual([...items.heldItems()], [ui.id]);
  // Each shows the other.
  assert.deepEqual(items.links(ui.id), {
    waitsFor: {
      id: api.id,
      title: "Ledger API",
      factory: "ledger",
      stage: "intake",
      merged: false,
    },
    waitedBy: [],
  });
  assert.deepEqual(
    items.links(api.id).waitedBy.map((l) => [l.id, l.factory]),
    [[ui.id, "default"]],
  );
});

test("the hold lifts when the other's Pull Request merges, or it is closed: each is due once", () => {
  const { store, items, make } = setup();
  const api = make("API");
  const ui = make("UI", undefined, api.id);
  const docs = make("Docs");
  const page = make("Page", undefined, docs.id);
  assert.deepEqual(items.linksDue(), []);

  items.updateItem(api.id, {
    pr_url: "https://github.com/a/b/pull/1",
    pr_merged: 1,
  });
  items.updateItem(docs.id, { stage: "cancelled", status: "done" });
  assert.deepEqual([...items.heldItems()], []);
  assert.deepEqual(items.linksDue(), [
    { itemId: ui.id, otherId: api.id, kind: "dependency_merged" },
    { itemId: page.id, otherId: docs.id, kind: "dependency_closed" },
  ]);
  // Once its Event is recorded, it is no longer due.
  for (const due of items.linksDue())
    store.addEvent(due.itemId, due.kind, { waitsFor: due.otherId });
  assert.deepEqual(items.linksDue(), []);
});

test("a cycle, a wait on itself, or on a Work Item that does not exist is refused", () => {
  const { items, make } = setup();
  const a = make("A");
  const b = make("B", undefined, a.id);
  const c = make("C", undefined, b.id);
  assert.throws(() => items.link(a.id, c.id), LinkRefused);
  assert.throws(() => items.link(a.id, a.id), LinkRefused);
  assert.throws(() => make("D", undefined, 999), LinkRefused);
  assert.throws(() => items.link(a.id, b.id), /cycle/);
  // Going on without it unlinks.
  items.link(c.id, null);
  assert.equal(items.item(c.id)?.waits_for, null);
  items.link(a.id, c.id);
  assert.equal(items.item(a.id)?.waits_for, c.id);
});
