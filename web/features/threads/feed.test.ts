import { describe, expect, it } from "vitest";
import type {
  ConversationSummaryDto,
  ThreadItemDto,
} from "../../../src/web/api.ts";
import { doneDayOf, feedSections } from "./feed";

// Local times, as dayLabel reads days in the browser's time zone.
const NOW = new Date(2026, 11, 19, 12).getTime();
const today = (h: number) => new Date(2026, 11, 19, h).toISOString();
const yesterday = (h: number) => new Date(2026, 11, 18, h).toISOString();

const item = (
  id: number,
  over: {
    group?: ThreadItemDto["group"];
    needsYou?: ThreadItemDto["needsYou"]["kind"];
    createdAt?: string;
    lastReplyAt?: string | null;
    closedAt?: string | null;
  } = {},
): ThreadItemDto =>
  ({
    id,
    group: over.group ?? "building",
    needsYou: { kind: over.needsYou ?? "none", label: null },
    updatedAt: over.closedAt ?? today(1),
    closedAt: over.closedAt ?? null,
    thread: {
      createdAt: over.createdAt ?? today(1),
      lastReplyAt: over.lastReplyAt ?? null,
    },
  }) as ThreadItemDto;

const talk = (
  id: number,
  createdAt: string,
  last?: string,
): ConversationSummaryDto =>
  ({
    id,
    createdAt,
    lastMessage: last ? { createdAt: last } : null,
  }) as ConversationSummaryDto;

const keys = (entries: { key: string }[]) => entries.map((e) => e.key);

describe("the Threads feed's sections (#183)", () => {
  it("pins open Work Items that need the Operator first, oldest first", () => {
    const { needsYou, active } = feedSections(
      [
        item(1, { needsYou: "spec", createdAt: today(9) }),
        item(2, { needsYou: "pr", createdAt: today(3) }),
        item(3, { createdAt: today(5) }),
      ],
      [],
      "all",
      NOW,
    );
    expect(keys(needsYou)).toEqual(["thread-2", "thread-1"]);
    expect(active.flatMap((d) => keys(d.entries))).toEqual(["thread-3"]);
  });

  it("orders Active by last activity, newest day and post first", () => {
    const { active } = feedSections(
      [
        item(1, { createdAt: yesterday(8), lastReplyAt: today(10) }),
        item(2, { createdAt: today(2) }),
      ],
      [
        talk(7, yesterday(1), today(11)),
        talk(8, yesterday(9)),
        talk(9, yesterday(3), yesterday(4)),
      ],
      "all",
      NOW,
    );
    expect(active.map((d) => d.label)).toEqual(["Today", "Yesterday"]);
    expect(keys(active[0]?.entries ?? [])).toEqual([
      "conversation-7",
      "thread-1",
      "thread-2",
    ]);
    expect(keys(active[1]?.entries ?? [])).toEqual([
      "conversation-8",
      "conversation-9",
    ]);
  });

  it("puts closed Work Items in Done by the day they closed, even one that needed the Operator", () => {
    const { needsYou, done } = feedSections(
      [
        item(1, { group: "complete", closedAt: yesterday(5) }),
        item(2, { group: "complete", closedAt: today(6), needsYou: "failed" }),
        item(3, { group: "complete", closedAt: today(8) }),
      ],
      [],
      "all",
      NOW,
    );
    expect(needsYou).toEqual([]);
    expect(done.map((d) => [d.label, keys(d.entries)])).toEqual([
      ["Today", ["thread-3", "thread-2"]],
      ["Yesterday", ["thread-1"]],
    ]);
    expect(doneDayOf(done, "thread-1")).toBe("Yesterday");
    expect(doneDayOf(done, "thread-9")).toBeUndefined();
    expect(doneDayOf(done, undefined)).toBeUndefined();
  });

  it("filters the posts inside each section", () => {
    const items = [
      item(1, { needsYou: "question" }),
      item(2),
      item(3, { group: "complete", closedAt: today(1) }),
    ];
    const talks = [talk(5, today(4))];
    const onlyTalks = feedSections(items, talks, "conversations", NOW);
    expect(onlyTalks.needsYou).toEqual([]);
    expect(onlyTalks.done).toEqual([]);
    expect(onlyTalks.active.flatMap((d) => keys(d.entries))).toEqual([
      "conversation-5",
    ]);
    const onlyItems = feedSections(items, talks, "items", NOW);
    expect(keys(onlyItems.needsYou)).toEqual(["thread-1"]);
    expect(onlyItems.active.flatMap((d) => keys(d.entries))).toEqual([
      "thread-2",
    ]);
    expect(onlyItems.done.flatMap((d) => keys(d.entries))).toEqual([
      "thread-3",
    ]);
  });

  it("shows no section under Archived: the archived list takes their place", () => {
    const sections = feedSections(
      [item(1, { needsYou: "spec" }), item(2)],
      [talk(5, today(4))],
      "archived",
      NOW,
    );
    expect(sections).toEqual({ needsYou: [], active: [], done: [] });
  });
});
