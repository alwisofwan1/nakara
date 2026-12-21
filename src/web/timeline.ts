// The channel feed's timeline (#234): posts by when they began, newest first,
// a page at a time. A page holds Work Items, in any state, and Conversations
// that are not archived; a cursor names the oldest post of the page above.
import type { Store } from "../db.ts";
import type { ConversationSummaryDto } from "./conversations.ts";
import { summaries } from "./conversations.ts";
import { type ThreadItemDto, threadItem } from "./thread.ts";

/** Posts a page holds at most (Q1). */
export const PAGE_SIZE = 50;

export type TimelinePostDto =
  | { kind: "item"; item: ThreadItemDto }
  | { kind: "conversation"; conversation: ConversationSummaryDto };

export interface TimelineDto {
  /** Newest start first. */
  posts: TimelinePostDto[];
  /** The cursor for the page before this one; null at the beginning. */
  next: string | null;
  /** Every post the feed holds, loaded or not: the filter's counts. */
  totals: { items: number; conversations: number };
}

/** At the same start time a Conversation sorts before a Work Item. */
const RANK = { c: 0, i: 1 } as const;
type Kind = keyof typeof RANK;
interface Cursor {
  at: string;
  kind: Kind;
  id: number;
}

/** A post's place: `<created_at>|<c or i><id>`. */
const encode = (c: Cursor) => `${c.at}|${c.kind}${c.id}`;

/** A cursor from the query, or undefined when it is not one. */
export function decode(text: string): Cursor | undefined {
  const match = /^(.+)\|([ci])(\d+)$/.exec(text);
  if (!match) return undefined;
  const [, at, kind, id] = match;
  if (!at || Number.isNaN(Date.parse(at))) return undefined;
  return { at, kind: kind as Kind, id: Number(id) };
}

/**
 * The bound on one kind: of the posts that began at the cursor's time, those
 * of a lower rank are all older, those of a higher rank none, and of the same
 * kind those with a lower id.
 */
const boundFor = (kind: Kind, before: Cursor | undefined) =>
  before === undefined
    ? null
    : {
        at: before.at,
        id:
          RANK[kind] < RANK[before.kind]
            ? Number.MAX_SAFE_INTEGER
            : RANK[kind] > RANK[before.kind]
              ? 0
              : before.id,
      };

const newer = (a: Cursor, b: Cursor) =>
  b.at.localeCompare(a.at) || RANK[b.kind] - RANK[a.kind] || b.id - a.id;

/** A page of a factory's feed (`factoryId` null: Home's, Conversations only). */
export function readTimeline(
  store: Store,
  factoryId: number | null,
  before: Cursor | undefined,
  limit = PAGE_SIZE,
): TimelineDto {
  const items =
    factoryId === null
      ? []
      : store.repos.items.timeline(factoryId, boundFor("i", before), limit + 1);
  const talks = store.repos.conversations.timeline(
    factoryId,
    boundFor("c", before),
    limit + 1,
  );
  const merged = [
    ...items.map((item) => ({
      key: { at: item.created_at, kind: "i" as const, id: item.id },
      item,
    })),
    ...talks.map((talk) => ({
      key: { at: talk.created_at, kind: "c" as const, id: talk.id },
      talk,
    })),
  ].sort((a, b) => newer(a.key, b.key));
  const page = merged.slice(0, limit);
  const shownTalks = summaries(
    store,
    page.flatMap((p) => ("talk" in p ? [p.talk] : [])),
  );
  const talkDto = new Map(shownTalks.map((c) => [c.id, c]));
  const posts = page.flatMap((p): TimelinePostDto[] => {
    if ("item" in p) return [{ kind: "item", item: threadItem(store, p.item) }];
    const conversation = talkDto.get(p.talk.id);
    return conversation ? [{ kind: "conversation", conversation }] : [];
  });
  const last = page.at(-1);
  return {
    posts,
    next: merged.length > limit && last ? encode(last.key) : null,
    totals: {
      items: factoryId === null ? 0 : store.repos.items.countOf(factoryId),
      conversations: store.repos.conversations.feedCount(factoryId),
    },
  };
}
