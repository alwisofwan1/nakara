// The Threads feed's order (#183, slice 2): Needs you pinned first, then what
// is active by last activity, then what is done, collapsed by day.
import type {
  ConversationSummaryDto,
  ThreadItemDto,
} from "../../../src/web/api.ts";
import { dayLabel } from "../../lib/format";

/** What the feed shows; Archived lists archived Conversations instead of the sections (#183). */
export type Filter = "all" | "items" | "conversations" | "archived";

export type Entry =
  | { kind: "item"; at: string; key: string; item: ThreadItemDto }
  | {
      kind: "conversation";
      at: string;
      key: string;
      conversation: ConversationSummaryDto;
    };

/** A day of posts, under its label. */
export interface Day {
  label: string;
  entries: Entry[];
}

export interface FeedSections {
  /** Open Work Items waiting on the Operator, oldest first. */
  needsYou: Entry[];
  /** Other open Work Items and Conversations, by day of last activity, newest first. */
  active: Day[];
  /** Complete and cancelled Work Items, by the day they closed, newest first. */
  done: Day[];
}

export const postId = (id: number) => `thread-${id}`;
export const conversationPostId = (id: number) => `conversation-${id}`;

/** When a Work Item was last active: its last reply, or when it began. */
const itemActivity = (item: ThreadItemDto) =>
  item.thread.lastReplyAt ?? item.thread.createdAt;

/** When a Conversation was last active: its last message, or when it began. */
const conversationActivity = (c: ConversationSummaryDto) =>
  c.lastMessage?.createdAt ?? c.createdAt;

const itemEntry = (item: ThreadItemDto, at: string): Entry => ({
  kind: "item",
  at,
  key: postId(item.id),
  item,
});

const newestFirst = (a: Entry, b: Entry) =>
  b.at.localeCompare(a.at) || b.key.localeCompare(a.key);

/** Sorted entries cut into days, in their order. */
function byDay(entries: readonly Entry[], now: number): Day[] {
  const days: Day[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.at, now);
    const day = days.at(-1);
    if (day?.label === label) day.entries.push(entry);
    else days.push({ label, entries: [entry] });
  }
  return days;
}

/**
 * The feed's three sections. The filter keeps Work Items, Conversations or
 * both in each; a Conversation is never in Needs you (Q2).
 */
export function feedSections(
  items: readonly ThreadItemDto[],
  conversations: readonly ConversationSummaryDto[],
  filter: Filter,
  now: number,
): FeedSections {
  const shownItems =
    filter === "conversations" || filter === "archived" ? [] : items;
  const shownTalks =
    filter === "items" || filter === "archived" ? [] : conversations;
  const needsYou: Entry[] = [];
  const active: Entry[] = [];
  const done: Entry[] = [];
  for (const item of shownItems) {
    if (item.group === "complete")
      done.push(itemEntry(item, item.closedAt ?? item.updatedAt));
    else if (item.needsYou.kind !== "none")
      needsYou.push(itemEntry(item, item.thread.createdAt));
    else active.push(itemEntry(item, itemActivity(item)));
  }
  for (const conversation of shownTalks)
    active.push({
      kind: "conversation",
      at: conversationActivity(conversation),
      key: conversationPostId(conversation.id),
      conversation,
    });
  return {
    needsYou: needsYou.sort(
      (a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key),
    ),
    active: byDay(active.sort(newestFirst), now),
    done: byDay(done.sort(newestFirst), now),
  };
}

/** The label of the Done day holding this post, if a Done day holds it. */
export const doneDayOf = (
  done: readonly Day[],
  key: string | undefined,
): string | undefined =>
  key === undefined
    ? undefined
    : done.find((day) => day.entries.some((e) => e.key === key))?.label;
