# Phone redesign, part 3: channels, Needs you and Catch up

> **Status: approved by the Operator on 2026-12-27,** with the direction and the mockup.
> This replaces the visual direction and the
> navigation of [part 1](phone-redesign.md) and [part 2](phone-redesign-2.md).

## Ringkasan untuk Operator

- **Navigasi bawah jadi global:** Home, Needs you, Activity, dan Search. Hamburger hilang.
- **Factory jadi channel.** Agents, Automations dan halaman Configure ada di detail
  channel, dibuka dengan mengetuk nama factory.
- **Needs you** menggantikan Inbox di HP, dengan mode **Catch up**: satu keputusan per kartu.
- **Satu composer per thread.** Jawaban, approval dan balasan memakai kolom yang sama.
- **Tampilan netral.** Bidang ungu, lembar membulat dan bubble Gema dilepas. Amber
  hanya untuk yang menunggu Anda.
- Dikerjakan dalam 4 PR. Tidak ada perubahan server. Desktop tidak berubah.

Mockup: [`d-channel.html`](../design/phone/d-channel.html). The content is invented. Where
the mockup and this text disagree, this text wins.

**Phone** means below `--breakpoint-drawer` (900px). The smallest supported viewport is
360 by 640px.

## Findings on the current phone screens

Seen on `main` (`25fb308`) with the test server, dark theme, 442px wide.

| # | What the Operator sees | Cause |
|---|---|---|
| F1 | Two designs. Factory pages have the violet header and a bottom navigation; Home, Inbox, Runs and `/items/:id` have the old top bar and none. | `web/app/shell.tsx` gives the phone layout only to `phoneChannel` and `fullThread`. |
| F2 | Telegram and Slack links open the old design. | They point at `/items/:id` (`src/intake/telegram.ts`, `src/intake/slack.ts`). |
| F3 | Two text fields stand on top of each other under a Question. | `QuestionAsk` has its own field, and the item composer stays below it. |
| F4 | "Needs you 17" shows 4 rows, and nothing says that it scrolls. | The list in `web/styles/threads.css` has `max-h-40`. |
| F5 | 25, 6 and 10 in the navigation look like unread counts. They count what the pages list. | `useChannelCounts` in `web/app/bottom-nav.tsx`. |
| F6 | The Inbox, the most important page away from the desk, is behind the menu button. | It is only in the drawer's rail. |
| F7 | A run says its agent and model twice. | The message head and the run card both name them. |

## Decisions

| # | Decision | By |
|---|---|---|
| D1 | Global navigation: Home, Needs you, Activity, Search | Operator, 2026-12-27 |
| D2 | Neutral surfaces, violet only as an accent | Operator, 2026-12-27 |
| D3 | Catch up is in the first version | Operator, 2026-12-27 |
| D4 | No merge from the Needs you list. Merge needs the thread or a Catch up card | Operator, 2026-12-27 |
| D5 | Conversations across factories and the digest become **# all** | Operator, 2026-12-27 |

## What the server sends, and what the mockup may show

No server change is needed. Every decision uses an endpoint that exists.

| On screen | Source |
|---|---|
| Decisions, their kind, summary, options, cost, waiting time | `GET /inbox`: `entries[]` (`kind`, `summary`, `approval.options`, `costUsd`, `at`) |
| Badge on Needs you | `GET /status`: `inbox`, as the rail does today |
| Factory rows: paused, broken, waiting, unread, running | `/factories`, `/status`, `/inbox`, `/conversations/unread`, `/runs?status=running` |
| Working now | `/runs?status=running`: agent, model, item, `startedAt` |
| Merge card: CI, diff size, head commit | `GET /items/:id/pr`, loaded when the card is next or current |
| Budget and run limit on a card | `GET /items/:id` |

The server does **not** send these, so no screen shows them: what an agent is doing now
("Reading the diff"), a risk level, an expected remaining cost, or a count of finished parts.
Money per factory today is not on Home either, because it would need one more request
per factory.

## Product behavior

### Navigation

1. The bar holds Home, Needs you and Activity in one pill, and Search in a disc beside it.
   Only Needs you has a count, in amber. 0 or unknown shows nothing.
2. It shows on Home, Needs you and Activity. It hides in a channel, a thread, Catch up,
   Search, a page opened from channel details, and while the keyboard is open.
3. Every page without the bar has a Back button. Back follows the browser's history. On a
   page opened from a link, a thread goes to its channel, and any other page goes to Home.
4. The drawer goes away on a phone. Its entries move:

| Today in the drawer or header | On a phone |
|---|---|
| Home, factories, agents at work, Add a factory | Home |
| Inbox | Needs you |
| Runs, workspace Connectors, Settings, Setup, theme, health | the sheet behind the avatar on Home |
| Threads tab and its filters, Archived included | the channel; filters in its details |
| Factory Activity | Activity, filtered by that factory; also a row in channel details |
| Agents, Automations, Blueprint, Connectors, Definition, Lessons, Settings | channel details |
| New work | "+" on Home, and "New work" in the channel's composer |
| ⌘K palette | Search |

5. While health is bad, the avatar has a red alert mark and its name says so.

### Home

6. From top to bottom: one line for what waits, with **Catch up**; **# all**; the
   factories; Working now. When nothing waits, the line says "Nothing waits for you".
7. A factory row is bold when it has unread or waiting work. Its second line is one of, in
   this order: "Definition has 1 error, not running", "Paused", "2 agents working",
   "Nothing running".
8. **# all** is the present Home feed at `/all`, with its composer, mentions and
   `/report`. On desktop `/all` opens `/home`. `/home?conversation=…` keeps working.

### Channel

9. The header has Back, the factory's name with its state below, and "4 need you" when
   something waits. That button opens Catch up for this factory only.
10. A post reads like a Slack message: who, when, the request line, one state line, then
    the replies with their agents. A post keeps every tag it has today.
11. The order and the paging stay (`feed.ts`, `useStickToBottom`). Newest is at the bottom.
12. Channel details is a bottom sheet: description, filters, then the pages. An active filter
    shows in the header, so a filtered feed is never mistaken for the whole.

### Thread

13. There is one text field. What waits stands inside the composer, above the field:

| Waits | Above the field | The field sends |
|---|---|---|
| Question | one button per suggested answer | the answer (`decision: "answer"`) |
| Spec | Approve Spec, Request changes, Read the Spec | the changes (`decision: "reject"`) |
| Pull Request | Merge, Request changes, Open PR, View diff | the changes |
| Budget, run limit, failed run | Raise budget, Raise run limit, Retry, Cancel | a message to the Foreman |
| Nothing | nothing | a message to the Foreman |

14. The placeholder and the Send button's name always say what sending does, for example
    "Say what should change" and "Send changes". A Spec is never rejected by a message that the
    Operator meant as a plain reply: with a Spec or Pull Request, the field sends changes only after
    **Request changes** is pressed. Before that it sends a message.
15. The part above the field is at most 45% of the visible height and scrolls inside. With the
    keyboard open it shrinks to its title.
16. A finished run is one line: result, duration, cost. A tap opens its details and log.
17. The Operator's messages are left-aligned with an avatar, like every other message.
18. The Foreman status card becomes one line above the composer, with Stop. It keeps the
    states and the limits of part 1 ("What the card shows"). The rings go.
19. `/items/:id` on a phone uses this layout, so links from Telegram and Slack land on it.

### Needs you

20. The list shows every entry, without a scroll area inside the page. "An agent waits on
    these" holds Questions, Specs and paused items. "Ready when you are" holds Pull Requests.
    Oldest is first in each.
21. Suggested answers, Approve Spec and Retry work from the list. A Pull Request offers
    "Review and merge", which opens the thread. A budget opens the present Raise budget dialog.
22. Reach approvals, logins, Connectors, rules, Daily Budget and lessons keep their cards,
    under "Setup and lessons" below the decisions.
23. Filters: All, Questions, Specs, Merge, Paused, then the factory. A filter with 0 is hidden.

### Catch up

24. It takes the decisions that wait when it opens, in the order of the list. New ones do not
    move the cards; the last screen says how many arrived.
25. A card shows kind, title, factory, stage, the summary, the facts from the table above and
    "Open the thread". Back from the thread returns to the same card.
26. **Skip for now** or a swipe to the left goes on without a decision. A swipe never decides.
27. If a decision was made elsewhere, the card says so and offers Next.
28. The last screen lists what was decided and how many were skipped.

### Undo

29. Approve Spec, a suggested answer and Retry wait 5 seconds before they are sent. The
    toast says "Approving the Spec" with **Undo**, then "Spec approved" once the server
    confirms. The UI never says that something happened before it did.
30. If the page is hidden or closed in those 5 seconds, the decision is sent at once with
    `keepalive`. A new decision sends the one before it.
31. If the server refuses, the item returns to the list and the toast gives the reason.
32. Merge, Raise budget and Cancel have no Undo. They keep the dialogs of today, and Merge
    keeps confirming the commit that was shown.

### Activity and Search

33. Activity holds Working now, then the runs and closed Work Items of today and yesterday from
    every factory. The numbers of part 2 (Outcomes, Quality, Learning) stay in the
    factory's own Activity.
34. Search uses the palette's data and has its field at the foot. The first result for typed
    text is "Ask the Foreman of #default", for the last factory that was open. It puts the text in
    that channel's composer and does not send it, so that Go on the keyboard never starts a
    Conversation by mistake. A number alone is a Work Item's, not a question.

### Visual rules

35. Phones use the desktop's colour tokens. The `phone-field`, `phone-sheet`, `bubble`,
    `bottom-nav` and `status-*` tokens go once no page uses them. Size and touch tokens stay.
36. Geist is the only family. Bricolage Grotesque is removed.
37. Solid amber is used only for the counts of what waits. The line on Home uses `attn-soft`. The part
    above the field is one plain card with the field (Operator, 2026-12-28).
38. One filled action per view, in `text` on `bg`. Send is the only violet fill.
39. A new page slides in over 260ms and Back reverses it. With reduced motion nothing slides.

## Slices

Each PR can be merged alone, leaves no dead end, and updates `DESIGN.md` for what it changes.

| PR | Contents | Behaviors |
|---|---|---|
| **1. Shell** | global navigation, Home, # all, channel header and details, avatar sheet, neutral surfaces. Needs you shows the present Inbox list in the new frame. | 1 to 12, 35 to 39 |
| **2. Thread** | one composer, run lines, status line, `/items/:id` | 13 to 19 |
| **3. Needs you** | the new list, Catch up, Undo | 20 to 32 |
| **4. The rest** | Activity, Search, frames of Runs, Settings, Connectors, Definition and Lessons, removal of the old tokens and font | 33, 34, cleanup |

## Verification

| # | Check |
|---|---|
| V1 | No sideways scroll and no cut label at 390 by 844 and 360 by 640, on every page |
| V2 | Every entry of the table in behavior 4 is reachable by tapping from Home |
| V3 | Each row of the table in behavior 13 sends the right request, and a plain reply never rejects a Spec |
| V4 | Exactly one text field in a thread, in each state |
| V5 | Undo sends nothing; no Undo sends once; hiding the page sends once; a 409 returns the item |
| V6 | A swipe sends no request |
| V7 | A `/items/:id` link opens the new thread, and Back leads to its channel |
| V8 | Composer, toast and status line do not cover each other at 360 by 640 with the keyboard open |
| V9 | Contrast 4.5:1 for text and 3:1 for the rest, in both themes; touch targets at least 40px |
| V10 | Desktop at 1440 and 900px: 0 pixels of difference from `main` |
| V11 | `npm run check`, typecheck, build, and the related tests |
| V12 | The Operator tries Catch up and typing on a real iPhone before PR 3 merges |

Tests that assert the Gema layout change with their slice: `phone`, `phone-status`, `phone-pages`,
`phone-definition`, and the phone steps of `shell`, `home`, `mobile` and `inbox`. Each PR
lists them.

## Out of scope

- Desktop.
- Push notifications, an installable app and offline use.
- Snoozing a decision until a later time. It needs the server.
- What an agent is doing now. It needs the harness work named S1 in part 1.

## Risks

- **It replaces work that merged on 2026-12-27.** The keyboard handling, the docked heights and
  the status logic are kept; mostly the look and the navigation go.
- **iOS Safari's own swipe back** starts at the left edge. Catch up only uses a swipe to the
  left, so the two do not meet.
- **`keepalive` requests** can still be lost if the phone loses its connection at that moment.
  The decision then stays in Needs you, so nothing is lost silently.
