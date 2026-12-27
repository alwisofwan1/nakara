import assert from "node:assert/strict";
import { test } from "node:test";

import { linkLabel, Store, stubFactorySeed } from "../db.ts";
import { deliverLinks } from "../orchestrator/links.ts";
import { LinkRefused } from "./items.ts";

// Linked Work Items (#148, #46): a Work Item waits for any number of others,
// possibly in other factories, and the waits never form a cycle.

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
  const make = (title: string, waitsFor: number[] = [], factoryId = main.id) =>
    items.createItem({
      title,
      request: title,
      source: "manual",
      factoryId,
      waitsFor,
    });
  const held = () => {
    const { runs, turns } = items.heldItems();
    return { runs: [...runs], turns: [...turns] };
  };
  const waits = (id: number) => items.links(id).waitsFor.map((l) => l.id);
  const count = (table: string) =>
    store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n;
  return { store, items, main, ledger, make, held, waits, count };
}

test("a Work Item made to wait for several, in two factories, waits in Intake and is held; each shows the other", () => {
  const { items, ledger, make, held } = setup();
  const api = make("Ledger API", [], ledger.id);
  const docs = make("Docs");
  const ui = make("Show the ledger", [docs.id, api.id]);
  assert.equal(ui.stage, "intake");
  assert.equal(ui.status, "waiting_human");
  assert.equal(docs.status, "active");
  assert.deepEqual(held(), { runs: [ui.id], turns: [ui.id] });
  assert.deepEqual(items.links(ui.id), {
    waitsFor: [
      {
        id: api.id,
        title: "Ledger API",
        factory: "ledger",
        stage: "intake",
        merged: false,
      },
      {
        id: docs.id,
        title: "Docs",
        factory: "default",
        stage: "intake",
        merged: false,
      },
    ],
    waitedBy: [],
  });
  for (const other of [api, docs])
    assert.deepEqual(
      items.links(other.id).waitedBy.map((l) => [l.id, l.factory]),
      [[ui.id, "default"]],
    );
});

test("it stays held until it is released; a closed one lets its Foreman take a turn, not start a run", () => {
  const { items, make, held } = setup();
  const a = make("A");
  const b = make("B");
  const c = make("C", [a.id, b.id]);
  assert.deepEqual(items.linksDue(), []);
  items.updateItem(a.id, { pr_merged: 1 });
  assert.deepEqual(items.linksDue(), []);
  assert.deepEqual(held(), { runs: [c.id], turns: [c.id] });
  items.updateItem(b.id, { stage: "cancelled", status: "done" });
  assert.deepEqual(held(), { runs: [c.id], turns: [] });
  assert.deepEqual(
    items.linksDue().map((d) => [d.itemId, d.closed.map((l) => l.id)]),
    [[c.id, [b.id]]],
  );
  items.closedTold(c.id, b.id);
  assert.deepEqual(items.linksDue(), []);
  assert.deepEqual(held(), { runs: [c.id], turns: [] });
});

test("release is final: a dependency's later PR holds a released item no more, but one that waits still", () => {
  const { items, make, held } = setup();
  const a = make("A");
  const b = make("B");
  const released = make("Released", [a.id]);
  const waiting = make("Waiting", [a.id, b.id]);
  items.updateItem(a.id, { pr_merged: 1 });
  items.releaseLinks(released.id);
  // Another PR of A was recorded.
  items.updateItem(a.id, { pr_merged: 0 });
  assert.equal(items.links(released.id).waitsFor[0]?.merged, true);
  assert.equal(items.links(waiting.id).waitsFor[0]?.merged, false);
  assert.deepEqual(held().runs, [waiting.id]);
  assert.throws(() => items.link(released.id, [b.id]), /no longer waits/);
});

test("a missing Work Item, one named twice, itself, and a cycle through a second link are refused, and leave nothing", () => {
  const { items, make, waits, count } = setup();
  const a = make("A");
  const x = make("X");
  const b = make("B", [x.id, a.id]);
  const c = make("C", [x.id, b.id]);
  const before = [count("work_items"), count("work_item_links")];
  assert.throws(() => make("D", [a.id, 999]), LinkRefused);
  assert.throws(() => make("D", [a.id, a.id]), /named twice/);
  assert.deepEqual([count("work_items"), count("work_item_links")], before);

  assert.throws(() => items.link(a.id, [x.id, a.id]), /cannot wait for itself/);
  assert.throws(() => items.link(b.id, [x.id, x.id]), /named twice/);
  // A is reached only over the second link of C, then the second of B.
  assert.throws(() => items.link(a.id, [c.id]), /cycle/);
  assert.throws(() => items.link(a.id, [x.id, c.id]), /cycle/);
  assert.deepEqual(waits(a.id), []);
  assert.deepEqual(waits(b.id), [a.id, x.id].sort());

  items.link(b.id, []);
  items.link(a.id, [c.id]);
  assert.deepEqual(waits(a.id), [c.id]);
});

test("going on without one removes only that link, and releases when all that is left has merged", () => {
  const { items, make, held, waits } = setup();
  const a = make("A");
  const b = make("B");
  const c = make("C");
  const d = make("D", [a.id, b.id, c.id]);
  items.updateItem(a.id, { pr_merged: 1 });
  assert.deepEqual(items.goOnWithout(d.id, b.id), { released: false });
  assert.deepEqual(waits(d.id), [a.id, c.id]);
  assert.equal(items.goOnWithout(d.id, b.id), undefined);
  assert.deepEqual(held().runs, [d.id]);
  assert.deepEqual(items.goOnWithout(d.id, c.id), { released: true });
  assert.deepEqual(held().runs, []);
  assert.equal(items.goOnWithout(d.id, a.id), undefined);
});

test("when a closed, unmerged dependency is deleted with its factory, the waiting item stays held and asks once", () => {
  const { store, items, ledger, make, held, count } = setup();
  const lost = make("Lost", [], ledger.id);
  const inside = make("Inside", [lost.id], ledger.id);
  const merged = make("Merged", [], ledger.id);
  const ui = make("UI", [lost.id]);
  const done = make("Done", [merged.id]);
  items.updateItem(merged.id, {
    pr_merged: 1,
    stage: "complete",
    status: "done",
  });
  deliverLinks(store);
  for (const { id } of [lost, inside])
    items.updateItem(id, { stage: "cancelled", status: "done" });

  store.repos.factories.deleteFactory(ledger.id);
  assert.equal(count("work_item_links"), 2);
  assert.deepEqual(held(), { runs: [ui.id], turns: [] });
  const [link] = items.links(ui.id).waitsFor;
  assert.deepEqual(link, {
    id: lost.id,
    title: "",
    factory: null,
    stage: "cancelled",
    merged: false,
  });
  deliverLinks(store);
  deliverLinks(store);
  assert.deepEqual(
    store
      .events(ui.id)
      .map((e) => [e.kind, JSON.parse(e.payload)] as const),
    [
      [
        "dependency_closed",
        { waitsFor: lost.id, label: `deleted Work Item #${lost.id}` },
      ],
    ],
  );
  assert.deepEqual(held(), { runs: [ui.id], turns: [] });
  // One released before the delete stays released.
  assert.equal(items.links(done.id).waitsFor[0]?.merged, true);
  assert.equal(
    linkLabel({ id: 0, factory: null }),
    "a Work Item lost in a rollback",
  );
});
