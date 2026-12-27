import { describe, expect, it } from "vitest";
import type {
  ConversationSummaryDto,
  ThreadItemDto,
} from "../../../src/web/api.ts";
import { archivedTimeline, doneDayOf, feedTimeline } from "./feed";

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

const posts = (days: { label: string; entries: { key: string }[] }[]) =>
  days.map((d) => [d.label, keys(d.entries)]);

describe("the Threads feed in chat order (#230)", () => {
  it("pins open Work Items that need the Operator apart, oldest first", () => {
    const { needsYou, days } = feedTimeline(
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
    expect(posts(days)).toEqual([["Today", ["thread-3"]]]);
  });

  it("keeps a waiting post where it began on a phone, which has no strip", () => {
    const { needsYou, days } = feedTimeline(
      [
        item(1, { needsYou: "spec", createdAt: today(9) }),
        item(3, { createdAt: today(5) }),
      ],
      [],
      "all",
      NOW,
      false,
    );
    expect(needsYou).toEqual([]);
    expect(posts(days)).toEqual([["Today", ["thread-3", "thread-1"]]]);
  });

  it("places every post where it began, oldest day and post first; a reply never moves it", () => {
    const { days } = feedTimeline(
      [
        item(1, { createdAt: yesterday(8), lastReplyAt: today(10) }),
        item(2, { createdAt: today(2) }),
      ],
      [
        talk(7, yesterday(1), today(11)),
        talk(8, yesterday(9)),
        talk(9, today(3), today(4)),
      ],
      "all",
      NOW,
    );
    expect(posts(days)).toEqual([
      ["Yesterday", ["conversation-7", "thread-1", "conversation-8"]],
      ["Today", ["thread-2", "conversation-9"]],
    ]);
  });

  it("keeps closed Work Items in the day they began, apart as its done, even one that needed the Operator", () => {
    const { needsYou, days } = feedTimeline(
      [
        item(1, {
          group: "complete",
          createdAt: yesterday(5),
          closedAt: today(9),
        }),
        item(2, { group: "complete", createdAt: today(6), needsYou: "failed" }),
        item(3, { group: "complete", createdAt: today(4) }),
        item(4, { createdAt: today(5) }),
      ],
      [],
      "all",
      NOW,
    );
    expect(needsYou).toEqual([]);
    expect(days.map((d) => [d.label, keys(d.entries), keys(d.done)])).toEqual([
      ["Yesterday", [], ["thread-1"]],
      ["Today", ["thread-4"], ["thread-3", "thread-2"]],
    ]);
    expect(doneDayOf(days, "thread-1")).toBe("Yesterday");
    expect(doneDayOf(days, "thread-4")).toBeUndefined();
    expect(doneDayOf(days, undefined)).toBeUndefined();
  });

  it("filters the posts and keeps their order", () => {
    const items = [
      item(1, { needsYou: "question" }),
      item(2, { createdAt: today(2) }),
      item(3, { group: "complete", createdAt: today(1) }),
    ];
    const talks = [talk(5, today(4))];
    const onlyTalks = feedTimeline(items, talks, "conversations", NOW);
    expect(onlyTalks.needsYou).toEqual([]);
    expect(posts(onlyTalks.days)).toEqual([["Today", ["conversation-5"]]]);
    const onlyItems = feedTimeline(items, talks, "items", NOW);
    expect(keys(onlyItems.needsYou)).toEqual(["thread-1"]);
    expect(posts(onlyItems.days)).toEqual([["Today", ["thread-2"]]]);
    expect(onlyItems.days.flatMap((d) => keys(d.done))).toEqual(["thread-3"]);
  });

  it("shows nothing of the feed under Archived; archived Conversations read oldest first", () => {
    expect(
      feedTimeline(
        [item(1, { needsYou: "spec" }), item(2)],
        [talk(5, today(4))],
        "archived",
        NOW,
      ),
    ).toEqual({ needsYou: [], days: [] });
    expect(
      posts(archivedTimeline([talk(6, today(2)), talk(4, yesterday(3))], NOW)),
    ).toEqual([
      ["Yesterday", ["conversation-4"]],
      ["Today", ["conversation-6"]],
    ]);
  });
});
