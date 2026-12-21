# Channel feed: older history on scroll (#234)

> **Status: APPROVED by the Operator (2026-12-21).** Every open question takes
> its proposed answer:
> - Q1: 50 posts a page.
> - Q2 (a): an old open Work Item shows once its page is loaded.
> - Q3: Home pages the same way.
> - Q4: the beginning header.

## Summary

The chat-order feed (#230) places each post where it began. The data under it
is cut by other rules, so the timeline has holes and an end:

- **Work Items.** Activity returns every open Work Item plus the 200 most
  recently *closed* ones (`CLOSED_LIMIT`, by `updated_at`).
- **Conversations.** The feed returns the 100 with the most recent
  *activity* (`conversations.feed`, by `last_message_id`).

So a Conversation from last week with no new message drops out, while an older
one that got a reply stays. Anything past the limits cannot be reached.

This spec pages the timeline by **when posts began**, as Slack does:

- The newest page loads first.
- Scrolling near the top loads the page before it, without moving what is
  being read.
- Reaching the first post shows the channel's beginning.

One slice, one PR. It covers the Factory feed and Home.

## Behavior

1. **Pages by start time.**
   - A page holds up to 50 posts (see Q1): Work Items, in any state, and
     Conversations that are not archived. They are the newest that began
     before the page below.
   - The feed opens with the newest page, at its foot, as today.
2. **Loading older.**
   - When the Operator scrolls within about one screen of the top, the page
     before loads.
   - While it loads, a quiet "Loading older posts…" line shows at the top.
   - When it arrives, the post the Operator was reading stays where it was on
     screen.
   - If a load fails, the line says so, with **Try again**.
3. **The beginning.** When there is nothing older, the top of the feed shows
   a header: "This is the very beginning of #<slug>", with the factory's
   description when it has one. Home's header reads "This is the very
   beginning of Home".
4. **Work Items that are still open** sit where they began, like any post,
   and appear once their page is loaded (see Q2). The Needs you strip still
   lists every waiting Work Item, whatever page it is on.
5. **Filters.**
   - The All, Work Items and Conversations filters show the loaded posts of
     their kind. Loading older carries on while the filter shows fewer posts
     than fill the screen.
   - The counts on the filter are totals from the server, not the number of
     loaded posts.
   - Archived is unchanged.
6. **Live.** A new post, a reply or a state change refreshes the loaded pages,
   as the feed refreshes today. A post never shows twice.
7. **Selection.** A deep link (`?item=` or `?conversation=`) to a post that
   is not loaded keeps loading older pages until the post is loaded, then
   scrolls to it. It stops after 20 pages; the panel still opens.

## Technical design

- **API.**
  - `GET /api/f/:slug/timeline?before=<cursor>` and, for Home,
    `GET /api/timeline?before=<cursor>` return:
    - `posts`: up to 50 `{ kind: "item", item } | { kind: "conversation", conversation }`;
    - `next`: the cursor of the oldest post in the page, or null when nothing
      is older;
    - `totals`: `{ items, conversations }`.
  - A cursor is opaque: `<created_at>|<kind><id>`. Pages are ordered by
    `(created_at, kind, id)` descending, so the order is stable.
- **Store.**
  - `items.timeline(factoryId, before, limit)` reads Work Items by start
    time.
  - `conversations.timeline(factoryId, before, limit)` reads Conversations
    that are not archived.
  - The route merges both and keeps the newest 50. Migration 036 adds the
    indexes `work_items(factory_id, created_at, id)` and
    `conversations(factory_id, created_at, id)`.
  - Item DTOs come from the same `itemView` and thread fields as Activity.
    Conversation DTOs come from the same summary as `readFeed`.
- **Web.**
  - `timelineQuery(slug)` is a `useInfiniteQuery` with key `["timeline", slug]`.
  - The `items` and `conversations` events refresh every loaded page. The
    refresh is not cancelled by the next change, because it refetches the
    pages in turn: changes in quick succession would otherwise keep
    restarting it, and nothing would show. A change that arrives meanwhile
    refreshes once more when it ends (`web/app/events.ts`).
  - `loadedPosts` reads each post once; `feedTimeline` places them.
  - `Older` (`web/features/threads/older.tsx`) sits at the feed's top. An
    `IntersectionObserver` with a one-screen margin fetches the next page.
    - Before a page is added, the first post in view and its position are
      recorded. A layout effect after the page is added scrolls by the
      difference. If the browser's scroll anchoring has already corrected
      it, the difference is 0.
  - The Needs you strip keeps reading Activity's open Work Items.

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Paging key | Last activity, closed time, start time | Start time | It is the feed's order (#230 Q1), so a page never leaves holes. |
| Page shape | N posts, or N days | 50 posts (Q1) | A busy day and an empty week cost the same request. |
| Cursor | Offset, or the last post's key | The last post's key | New posts at the head do not shift the pages below. |

## Open questions

- **Q1. Page size.** **Proposed:** 50 posts. The alternatives are 100 posts
  or 7 days.
- **Q2. Old Work Items that are still open.**
  - (a) **Proposed:** as in Slack, shown only when their page is loaded.
    Waiting ones are always in the Needs you strip; running ones are in
    Agents at work and the Inbox.
  - (b) Always loaded, wherever they began.
- **Q3. Home.** **Proposed:** the same paging. The alternative leaves Home
  on its 100-Conversation list.
- **Q4. Beginning header.** **Proposed:** yes, "This is the very beginning
  of #<slug>" with the description. The alternative is no header.

## Out of scope

- Archived: it keeps its own list.
- Search in the feed (⌘K already finds old posts).
- Jumping to a date.

## Validation criteria

- Store tests:
  - pages run by start time and do not overlap;
  - the cursor is stable when new posts arrive;
  - archived Conversations are left out;
  - totals.
- API test: `next` is null at the end.
- e2e, with a fixture that holds more than one page:
  - opening shows the newest page;
  - scrolling to the top loads the older page, and the post in view stays put;
  - the beginning header shows at the end;
  - a deep link to the oldest post opens it.
