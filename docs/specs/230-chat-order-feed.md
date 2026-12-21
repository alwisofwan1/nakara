# Channel feed in chat order (#230)

> **Status: APPROVED by the Operator (2026-12-21).** Decisions:
> - Q1 (b): a post sits where it began, as in Slack. Replies never move it.
> - Q2 (a): one "N done" row per day.
> - Q3 (a): a Needs you strip pinned above the feed.
> - Q4: Home reads the same way.
> - Q5: older history is a follow-up issue.

## Summary

The Operator checked the deployed app (2026-12-20) and found the channel feed
reads backwards next to Slack. The newest posts are at the top, and the
**Done** days sit between the latest posts and the composer. Scrolling up does
not go back in time.

This spec turns the feed into a chat timeline:

- Oldest at the top. The newest post sits right above the composer.
- The page opens at the bottom.
- Scrolling up goes back in time.
- Done Work Items stay at their place in time.
- What needs the Operator is pinned outside the timeline.

This **reverses #183 Q1**, which chose a top-down feed ("Needs you, then
Active newest first, then Done; opens at the top"). That spec's other rules
(Archived, unread, row tags) stay.

Two slices, two PRs:

1. **Chat order.** Timeline order, Done rows inside their day, the Needs you
   strip, opening at the bottom. The Factory feed and Home's feed.
2. **Live scrolling.** Stick to the bottom while there; a "New activity" pill
   when scrolled up; no jumps when a Done row opens.

## How it works today

- `web/features/threads/feed.ts` `feedSections` returns three sections:
  - `needsYou`: oldest first;
  - `active`: by day, newest day and newest post first;
  - `done`: by day closed, newest first.
- `web/features/threads/threads.tsx` renders the sections in order Archived,
  Needs you, Active, Done, then the composer.
  - The composer dock is `sticky bottom-0`.
  - The page (the `main` scroller) opens at the top.
  - A selected post (`?item=` or `?conversation=`) is brought into view with
    `scrollIntoView({block: "nearest"})`, and its Done day opens.
- Home (`web/features/home/home.tsx`) uses `feedSections(...).active` for its
  Conversations, so it reads newest first too.
- Activity returns every open item and the latest 200 closed ones
  (`CLOSED_LIMIT`).

## Slice 1: chat order

### Behavior

1. **Timeline.**
   - Days run oldest to newest, under the existing day dividers ("Today",
     "Wednesday, December 16").
   - Inside a day, posts run oldest to newest.
   - A post's time is **when it began**, as in Slack (Q1): the Work Item's
     or Conversation's creation. A reply never moves a post; the row's reply
     count and "last reply" show that the thread is alive.
2. **Done inside its day.** A done Work Item stays in the day it began (Q1).
   Each day with done Work Items ends with one collapsed row, "N done" (the
   same row as today, without the date, which the divider shows). Opening it
   shows that day's done posts in time order. A day that has only done items
   shows its divider and the row (Q2).
3. **Needs you strip.**
   - Open Work Items waiting on the Operator are not posts in the timeline.
   - They appear in a strip pinned above the feed, under the filter: "Needs
     you · N", with one compact link per item (title and what it waits for),
     oldest first.
   - Activating a link opens that thread in the panel, as clicking its post
     does today.
   - The strip collapses to a single line when it holds more than 3 items,
     and is absent when empty (see Q3).
4. **Opens at the bottom.**
   - On load, and when the filter changes, the feed is scrolled so the newest
     post sits right above the composer. The Operator never sees the top
     first: the position is set before paint.
   - A short feed still docks the composer at the window's foot, with the
     posts just above it.
5. **Selection.**
   - `?item=` or `?conversation=` scrolls that post into view, centred,
     instead of the bottom. A Needs you item opens in the panel; its
     strip link shows as selected.
   - A done post's day row opens.
   - Closing the panel keeps the scroll position and returns focus to the
     post, as today.
6. **Filters.** All, Work Items and Conversations keep the timeline order and
   open at the bottom. Archived lists archived Conversations oldest first,
   also opening at the bottom.
7. **Home** reads the same way: its Conversations oldest first, newest above
   its composer, opening at the bottom (see Q4).

### Technical design

- `feed.ts`:
  - `feedTimeline(items, conversations, filter, now)` returns
    `{ needsYou: Entry[]; days: TimelineDay[] }`, where
    `TimelineDay = { label; entries: Entry[]; done: Entry[] }`.
    `entries` and `done` are ascending, and days are ascending.
  - `doneDayOf` reads `days`. `feedSections` goes, and Home uses
    `feedTimeline`.
- `threads.tsx`:
  - Renders the strip, then the days, each with its posts and then its
    `DoneDay` row.
  - A `useLayoutEffect` sets the page scroller to its bottom once the posts
    first render, and again on a filter change, unless a post is selected.
- `useStickToBottom(ready, view, selected)` in `web/lib/bottom-anchor.ts`,
  shared by the feed and Home. The page keeps growing after the first paint
  (Conversations, fonts), so slice 1 already holds the foot. While the page
  sits there, a `ResizeObserver` on the body keeps it there. Only a scroll the
  Operator makes (wheel, touch, key, pointer) lets go, and coming back to the
  foot holds again. This is slice 2's item 1, done early.

## Slice 2: live scrolling

### Behavior

1. **Stick to the bottom.** While the Operator is within one post of the
   bottom, a new post or a post growing (a new reply count, a status) keeps
   the view at the bottom.
2. **Scrolled up.** The position is kept. A "New activity ↓" pill appears
   above the composer when something new lands below the view. Activating it
   scrolls smoothly to the bottom and hides it. Reaching the bottom by hand
   hides it too.
3. **No jumps.** Opening or closing a Done row, a post leaving for the Needs
   you strip or coming back from it, or the strip changing size does not move what the Operator is
   reading. This uses the browser's scroll anchoring, plus a manual
   correction where a post above the view changes height.
4. **Reduced motion.** The pill's scroll is instant when the Operator prefers
   reduced motion.

### Technical design

- `useStickToBottom` (slice 1 already holds the foot) gains a "has new
  below" flag, set when posts change while not at the foot.
- The pill is a button in the composer dock, labelled for screen readers
  ("New activity below").

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Feed direction | Top-down (#183 Q1) or chat order | Chat order | The Operator asked for Slack's reading order. |
| Where Needs you goes | Its own section in the timeline, or pinned | Pinned strip (Q3) | A section at the top or bottom breaks the timeline. Pinned, it is visible at the bottom, where the page opens. |
| Who scrolls | The feed as its own scroller, or the page | The page, as today | It keeps the sticky composer, the panel beside the feed and the browser's own scroll anchoring. |

## Assumptions

- **A1.** No API change. The order is the web's. Activity still sends every
  open item and 200 closed ones.
- **A2.** The thread panel (a Work Item's replies, a Conversation) is already
  chat order and is unchanged.
- **A3.** The Inbox and the Activity page are lists, not chats, and are
  unchanged.

## Open questions

- **Q1. A post's place in time.**
  - (a) **Proposed:** last activity, as today. A reply moves a post to the
    bottom, so live work sits by the composer, and done items sit on the day
    they closed.
  - (b) Slack's way: when the post began. Replies never move it, but
    long-running work drifts up out of view.
- **Q2. Done Work Items.**
  - (a) **Proposed:** one collapsed "N done" row at the end of each day.
  - (b) Shown as ordinary posts, dimmed.
  - (c) Left out of the timeline; seen only through the Work Items filter.
- **Q3. Needs you.**
  - (a) **Proposed:** a strip pinned above the feed.
  - (b) A strip just above the composer.
  - (c) No strip; the posts stay in the timeline with their badge, and the
    Inbox covers it.
- **Q4. Home's feed.** **Proposed:** the same chat order. The alternative
  leaves Home as it is.
- **Q5. Older history** (load more when scrolling to the top, past the 200
  closed items). **Proposed:** out of scope, as a follow-up issue. The
  alternative adds it as slice 3, with an Activity cursor.

## Out of scope

- Paging older history (Q5).
- Read markers ("New since you last looked" divider).

## Validation criteria

### Slice 1
- `feed.test.ts`:
  - days and posts ascending;
  - done items in their day's `done`;
  - Needs you items out of the days;
  - filters keep the order.
- e2e:
  - the page opens with the newest post visible right above the composer,
    and the top of the feed is not visible;
  - scrolling up shows older days;
  - a deep link to an old done item opens its row and shows it;
  - the Needs you strip opens its thread;
  - no horizontal overflow at mobile width.

### Slice 2
- e2e:
  - at the bottom, a new Conversation keeps the bottom in view;
  - scrolled up, the pill appears and takes the view to the bottom;
  - opening a Done row above the view does not move the post being read.
