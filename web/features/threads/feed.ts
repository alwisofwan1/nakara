// The Threads feed's order: chat order (#230), as in Slack. Every post sits
// where it began, oldest at the top and the newest by the composer; a reply
// never moves it. Done Work Items collapse into one row at the end of their
// day, and what needs the Operator is pinned in a strip instead.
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

/** A day of the timeline, under its label: its posts, then its done Work Items, both oldest first. */
export interface TimelineDay {
  label: string;
  entries: Entry[];
  done: Entry[];
}

export interface FeedTimeline {
  /** Open Work Items waiting on the Operator, oldest first: the pinned strip. */
  needsYou: Entry[];
  /** Every other post by the day it began, oldest day first. */
  days: TimelineDay[];
}

export const postId = (id: number) => `thread-${id}`;
export const conversationPostId = (id: number) => `conversation-${id}`;

const itemEntry = (item: ThreadItemDto): Entry => ({
  kind: "item",
  at: item.thread.createdAt,
  key: postId(item.id),
  item,
});

const conversationEntry = (conversation: ConversationSummaryDto): Entry => ({
  kind: "conversation",
  at: conversation.createdAt,
  key: conversationPostId(conversation.id),
  conversation,
});

const oldestFirst = (a: Entry, b: Entry) =>
  a.at.localeCompare(b.at) || a.key.localeCompare(b.key);

/** Ascending entries cut into days, oldest day first; done items apart in each day. */
function byDay(
  entries: readonly Entry[],
  now: number,
  isDone: (e: Entry) => boolean = () => false,
): TimelineDay[] {
  const days: TimelineDay[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.at, now);
    let day = days.at(-1);
    if (day?.label !== label) {
      day = { label, entries: [], done: [] };
      days.push(day);
    }
    (isDone(entry) ? day.done : day.entries).push(entry);
  }
  return days;
}

/**
 * The feed in chat order (#230): every post where it began, as in Slack, by
 * day, oldest first, so the newest sits by the composer. Done Work Items stay
 * in their day, apart; open ones waiting on the Operator leave the timeline
 * for the Needs you strip, unless there is none (`pinned` false). A
 * Conversation is never in Needs you (#183 Q2).
 */
export function feedTimeline(
  items: readonly ThreadItemDto[],
  conversations: readonly ConversationSummaryDto[],
  filter: Filter,
  now: number,
  /** False on a phone: a waiting post stays where it began. */
  pinned = true,
): FeedTimeline {
  const shownItems =
    filter === "conversations" || filter === "archived" ? [] : items;
  const shownTalks =
    filter === "items" || filter === "archived" ? [] : conversations;
  const needsYou: Entry[] = [];
  const timeline: Entry[] = shownTalks.map(conversationEntry);
  for (const item of shownItems) {
    if (pinned && item.group !== "complete" && item.needsYou.kind !== "none")
      needsYou.push(itemEntry(item));
    else timeline.push(itemEntry(item));
  }
  return {
    needsYou: needsYou.sort(oldestFirst),
    days: byDay(
      timeline.sort(oldestFirst),
      now,
      (e) => e.kind === "item" && e.item.group === "complete",
    ),
  };
}

/** Archived Conversations in chat order: when they began, oldest first. */
export function archivedTimeline(
  conversations: readonly ConversationSummaryDto[],
  now: number,
): TimelineDay[] {
  return byDay(conversations.map(conversationEntry).sort(oldestFirst), now);
}

/** The label of the day whose Done row holds this post, if one does. */
export const doneDayOf = (
  days: readonly TimelineDay[],
  key: string | undefined,
): string | undefined =>
  key === undefined
    ? undefined
    : days.find((day) => day.done.some((e) => e.key === key))?.label;
