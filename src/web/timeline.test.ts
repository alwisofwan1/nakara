import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../db.ts";
import { decode, readTimeline, type TimelineDto } from "./timeline.ts";

/** A factory's feed: Work Items and Conversations, each begun at a given minute. */
function feed() {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const factory = store.repos.factories.defaultFactory().id;
  const at = (minute: number) =>
    new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
  const item = (minute: number, stage?: "complete") => {
    const made = store.createItem({
      title: `item ${minute}`,
      request: "r",
      source: "manual",
    });
    store.db
      .prepare("UPDATE work_items SET created_at = ? WHERE id = ?")
      .run(at(minute), made.id);
    if (stage) store.updateItem(made.id, { stage });
    return made.id;
  };
  const talk = (minute: number, factoryId: number | null = factory) => {
    const { conversation } = store.repos.conversations.start(
      factoryId,
      `talk ${minute}`,
    );
    store.db
      .prepare("UPDATE conversations SET created_at = ? WHERE id = ?")
      .run(at(minute), conversation.id);
    return conversation.id;
  };
  return { store, factory, item, talk, at };
}

const keys = (page: TimelineDto) =>
  page.posts.map((p) =>
    p.kind === "item" ? `i${p.item.id}` : `c${p.conversation.id}`,
  );

test("the timeline pages Work Items and Conversations by when they began, newest first, without overlap (#234)", () => {
  const f = feed();
  const a = f.item(1, "complete");
  const b = f.talk(2);
  const c = f.item(3);
  const d = f.talk(4);
  const e = f.item(5);
  const first = readTimeline(f.store, f.factory, undefined, 2);
  assert.deepEqual(keys(first), [`i${e}`, `c${d}`]);
  assert.equal(
    first.posts[0]?.kind === "item" && first.posts[0].item.thread.createdAt,
    f.at(5),
  );
  assert.ok(first.next);
  const second = readTimeline(f.store, f.factory, decode(first.next), 2);
  assert.deepEqual(keys(second), [`i${c}`, `c${b}`]);
  const third = readTimeline(f.store, f.factory, decode(second.next ?? ""), 2);
  // A closed Work Item is a post like any other; nothing older: no next.
  assert.deepEqual(keys(third), [`i${a}`]);
  assert.equal(third.next, null);
  assert.deepEqual(first.totals, { items: 3, conversations: 2 });

  // A post that begins now goes on top; the pages below keep their cursor.
  f.talk(9);
  assert.deepEqual(
    keys(readTimeline(f.store, f.factory, decode(first.next), 2)),
    [`i${c}`, `c${b}`],
  );
});

test("posts that began at the same time page apart: a Conversation sorts below a Work Item, then by id (#234)", () => {
  const f = feed();
  const talks = [f.talk(1), f.talk(1)];
  const items = [f.item(1), f.item(1)];
  const seen: string[] = [];
  let next: string | null | undefined;
  do {
    const page = readTimeline(
      f.store,
      f.factory,
      next ? decode(next) : undefined,
      1,
    );
    seen.push(...keys(page));
    next = page.next;
  } while (next);
  assert.deepEqual(seen, [
    `i${items[1]}`,
    `i${items[0]}`,
    `c${talks[1]}`,
    `c${talks[0]}`,
  ]);
});

test("archived Conversations and other feeds stay out; Home's timeline has Conversations only (#234)", () => {
  const f = feed();
  const kept = f.talk(1);
  const archived = f.talk(2);
  f.store.repos.conversations.archive(archived);
  const home = f.talk(3, null);
  f.item(4);
  const page = readTimeline(f.store, f.factory, undefined);
  assert.equal(page.posts.length, 2);
  assert.ok(keys(page).includes(`c${kept}`));
  assert.equal(page.totals.conversations, 1);
  const homePage = readTimeline(f.store, null, undefined);
  assert.deepEqual(keys(homePage), [`c${home}`]);
  assert.deepEqual(homePage.totals, { items: 0, conversations: 1 });
  assert.equal(homePage.next, null);
});

test("a cursor is read back only when it is one (#234)", () => {
  assert.deepEqual(decode("2026-12-01T00:01:00.000Z|i12"), {
    at: "2026-12-01T00:01:00.000Z",
    kind: "i",
    id: 12,
  });
  assert.equal(decode("nonsense"), undefined);
  assert.equal(decode("yesterday|c1"), undefined);
});
