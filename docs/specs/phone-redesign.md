# Phone redesign: bottom navigation, a compact thread and the Foreman status card

> **Status: approved by the Operator (2026-12-26) and implemented.** Work Item 43.
> The Operator's answers (2026-12-26):
> - Q1: direction **C · Gema**.
> - Q2: the tool's target comes **later**. S1, S2 and S3 stay out of this PR.

## Ringkasan untuk Operator

- HP memakai arah **Gema**: header ungu, lembar isi membulat, navigasi bawah,
  bubble untuk pesan Operator, composer satu baris yang membesar.
- Kartu status di atas composer menunjukkan apa yang sudah dimulai Foreman. Satu
  cincin bertambah untuk tiap alat baru, sampai 4 cincin.
- Tampilan HP berlaku di bawah 900px. Layar terkecil yang didukung 360 × 640px.
  Desktop tidak berubah.
- Beberapa aturan `DESIGN.md` berubah, khusus HP. Daftar dan kalimat barunya ada
  di bagian "DESIGN.md: rules that change".

## Summary

On a phone, the first message of a thread starts 293px down an 844px screen,
the tabs are cut at "Automa…", and the composer floats mid-screen. This work
gives the phone its own layout: a bottom navigation, one header, bubbles for
the Operator, a one-line composer that grows, and a card that shows what the
Foreman has really started. Desktop does not change.

**Phone** means a viewport narrower than `--breakpoint-drawer` (900px), the
`max-drawer` variant. **Desktop** means 900px and wider. **Smallest supported
viewport** means 360 by 640px. The Operator saw both limits and raised no
objection.

## Findings on the current phone screens

Measured on the test server (`tests/server.ts`) at 390 by 844px.

| # | What the Operator sees | Cause |
|---|---|---|
| F1 | Three bars and a head stand above the first message. Top bar 46px, channel header 64px, back bar 45px, then the title, pills and button. The first message starts at 293px. | `web/app/shell.tsx` always renders the top bar. `web/app/channel-header.tsx` renders on every factory page. `ConversationPanel` in `web/features/threads/conversation-thread.tsx` adds `.thread-panel-bar` and `.conversation-head`. |
| F2 | The tabs are cut at "Automa…", and Configure is out of sight. The tabs need 469px and get 256px (226px at 360px). | `.channel-tabs` in `web/styles/shell.css` scrolls sideways with a hidden scrollbar. Nothing shows that more tabs exist. |
| F3 | The composer of a short thread stands mid-screen with empty space below it. | Below 900px `.thread-panel` is `static h-auto`, and `.conversation-reply` is `sticky bottom-0` (end of `web/styles/threads.css`). Sticky holds an element back only when content is long. |
| F4 | Send and Stop sit at the left, beside the paperclip. | `.thread-composer-hint` is the flexible spacer. Below 900px it is `display: none`, so nothing pushes the button right. |
| F5 | The composer is 108px high in a thread and 164px high in the list, before any typing. | `rows={2}` in `ReplyComposer` and `ThreadComposer`, plus a separate button row and, in the list, the mode switch. |
| F6 | "Foreman is thinking" gives no information until the first delta. | The `waiting && !streaming` branch in `ConversationPanel`. ADR 0007 asks for a line that names what the Foreman does. |
| F7 | A rename cannot be cancelled on a phone. | `ConversationTitle` cancels only with Escape. A phone keyboard has no Escape key. |
| F8 | iOS Safari zooms the page when a field gets focus. | The fields use `text-body` (14px). Safari zooms for fields below 16px. |
| F9 | Safe areas have no effect. | `web/index.html` does not set `viewport-fit=cover`, so `env(safe-area-inset-*)` is 0. |
| F10 | A Work Item thread already scrolls inside itself with its composer at the foot. | `.thread-panel:has(> .thread-panel-body-item)` and `useStickInElement`. The Conversation must use the same pattern. |

## The Foreman status: what the data can say

### Data the server sends today

| Source | Fields | Meaning |
|---|---|---|
| `GET /api/conversations/:id` (`ConversationDetailDto` in `src/web/conversations.ts`) | `turns[]`: `id`, `factory`, `status`, `startedAt`, `endedAt`, `costUsd` | `status` is `queued`, `running`, `succeeded`, `failed`, `cancelled` or `interrupted`. While queued, `startedAt` is the creation time. `markRunStarted` (`src/db/runs.ts:357`) replaces it with the real start. `costUsd` stays 0 until the turn ends. |
| `conversation_delta` on `/api/events` (`Streaming` in `src/orchestrator/conversation-live.ts`) | `conversationId`, `turnId`, `text`, `tools` | The text so far, and the tool names started so far. Each name appears once, in the order of its first start. Nothing is stored. |
| The same stream, on connect | the latest snapshot of every turn that has text or a tool | A tab that reconnects gets the current state. |
| `conversation` change events | no payload | The client refetches the detail. A final message replaces the stream. |
| Client only, `web/app/live-events.ts` | `connecting`, `live`, `lost` | `lost` means no event for 35s, or a closed stream. The client then polls every 4s. |

Limits that the card must respect:

- `tools` holds names only. It has no file, run number, query or argument.
- A second call to the same tool sends nothing. The last name in `tools` is the
  last **new** tool, not always the last call.
- No event says that a tool ended. The card must never say "reading now" or
  "done".
- A started tool can still be refused or can fail.
- claude and pi stream text. qwen and codex send none until the answer is
  stored. codex reports only its MCP calls.
- One turn of a Conversation runs at a time, also at Home
  (`startTurns` in `src/orchestrator/scheduler.ts`). Other Foremen are `queued`.

### What the card shows

The card has a small first line, a main line and a note.

| State | Condition, first match wins | First line | Main line | Note |
|---|---|---|---|---|
| Hidden | no `queued` or `running` turn, and no delta for an unfinished turn | | | |
| Reconnecting | live state is `lost` | "Connection lost" | "Reconnecting" | "Last update 0:38 ago. The Foreman may still be working." |
| Stopping | this tab's `POST /stop` was accepted, and the turn is unfinished | "Foreman" | "Stopping" | "What is written so far stays." |
| Waiting | a turn is `queued`, none is `running`, and no delta exists | "Foreman" | "Waiting to start" | "It has not started yet." |
| Writing | the last change the tab saw added `text` | "Foreman is working" | "Writing the answer" | "4 tools used", or nothing for 0 |
| Working | a tool has started | "Foreman is working" | the latest new tool, as "Code search" | "Before: " and the earlier tools, newest first, at most two lines |
| No detail | the turn is `running`, with no tool and no text | "Foreman is working" | "No tool yet" | |

- **The main line in Working** names the latest tool that started. The words
  "is working" describe the Foreman, not the tool.
- **Rings** equal the number of new tools, at most 4. Waiting, stopping and
  reconnecting use the idle colours, and nothing moves.
- **Elapsed time** counts from `startedAt`. It never shows less than 0:00. It is
  hidden while reconnecting.
- **After a snapshot** (first load or reconnect), the tab does not know if text
  or a tool came last. If `text` is not empty, the card shows Writing.
- **At Home**, the first line names the factory: "Foreman of #harbor is working".
- **After a stop**, the card goes when the stored message arrives. The message
  keeps the tag "Stopped by you", or the line "Stopped before the Foreman
  answered."
- **After a failure**, the card goes. The existing line stays: "The Foreman could
  not answer: …".
- **When the Daily Budget holds the turn**, the card shows Waiting. The existing
  Nakara message above it gives the reason.
- **Another tab** does not know that this tab pressed Stop. It shows Working
  until the message arrives. That is true for that tab.
- **The card never shows** a percentage, a remaining time, a cost or a step
  count out of a total. The server sends none of these.

Tool names become nouns through one pure function, `toolNoun`:

| Tool | Noun | Tool | Noun |
|---|---|---|---|
| `factory_status` | Factory status | `offer_work_item` | Work Item offer |
| `needs_attention` | Needs you | `offer_actions` | Action offer |
| `list_work_items` | Work Items | `Read` | Files |
| `get_work_item` | Work Item detail | `Grep` | Code search |
| `list_pull_requests` | Pull requests | `Glob` | File names |
| `github_status` | GitHub status | `Bash` | Commands |
| `search_conversations` | Past Conversations | any other | `toolLabel(tool)` as today |
| `get_conversation` | Conversation detail | | |

The first ten names have the prefix `mcp__nakara__`. A Connector keeps its name,
as in "sentry · search issues".

### Data the server does not send

These are options for later. The Operator chose "later" (Q2), so this PR contains
none of them.

| Option | Gives | Cost |
|---|---|---|
| **S1. Tool target** | "Files: src/web/api.ts", "Run #212" (the example in ADR 0007) | Medium. `toolUses` in `src/harness/claude.ts` returns names only. claude's streamed tool block starts with an empty input, so the target must come from the later complete message. Each harness needs its own parser and fixtures. The server must send only allowlisted fields, cut to a fixed length. |
| **S2. Tool end and repeat** | "Files, 3 calls", a true "now" | Medium. Needs an end event per harness and a counter in `Streaming`. codex and claude report ends differently. |
| **S3. Start phases** | "Preparing the checkout", "Starting the sandbox" | Small. `conversation-runner.ts` already measures them for its log. They pass before `markRunStarted`, so `Streaming` must begin earlier. |

## Visual direction: Gema

![Gema board](../design/phone/c-gema-board.png)

| | Light | Dark |
|---|---|---|
| Thread list | [PNG](../design/phone/c-gema-list-light.png) | [PNG](../design/phone/c-gema-list-dark.png) |
| Thread open | [PNG](../design/phone/c-gema-thread-light.png) | [PNG](../design/phone/c-gema-thread-dark.png) |
| Foreman working | [PNG](../design/phone/c-gema-working-light.png) | [PNG](../design/phone/c-gema-working-dark.png) |
| Typing, keyboard open | [PNG](../design/phone/c-gema-composing-light.png) | [PNG](../design/phone/c-gema-composing-dark.png) |
| Card in every state, header with a problem | [PNG](../design/phone/c-gema-states-light.png) | [PNG](../design/phone/c-gema-states-dark.png) |

Source: [`c-gema.html`](../design/phone/c-gema.html). It is self-contained and
also shows the ring's motion. It uses invented content at 390 by 844px.

- **Idea.** The nekara, a bronze drum whose face is made of rings. Each new tool
  adds one ring.
- **Structure.** A violet field holds the header. A rounded sheet holds the
  content. Composer and navigation are pills at the foot of the sheet. The status
  card is docked above the composer, so it stays in view while the Operator reads
  older messages.
- **Typography.** Bricolage Grotesque for the factory name, the thread name, the
  card's main line and small headings. Geist for everything else. Geist Mono for
  code, as today.
- **Colour.** Violet is a surface, not only an accent. "Needs you" is a solid
  amber block in light and a deep amber block in dark.
- **Shape.** Pills, discs, a 26px sheet and card, a 22px bubble with one 6px
  corner.
- **Motion.** The navigation pill slides to the new page (`--duration-panel`). A
  new ring grows from 60% and fades in (`--duration-enter`). The outer ring
  breathes from 90% to 104% in scale and from 100% to 35% in opacity
  (`--duration-ring`, looped). It breathes only in the states Working, No detail
  and Writing. In No detail there is no ring, so nothing moves.
- **Reduced motion.** The rings stand still. A new ring and the navigation pill
  appear in place at once.
- **Ring limit.** The card draws at most 4 rings. The text names or counts the
  tools, so rings are never the only signal.
- **List rows.** A mockup row shows part of its tags. Implementation keeps every
  tag that a post has today: attention, offer, files, pull request, repository,
  links and new count.
- **UI words** stay English, as in the product. Message content in the mockups is
  Indonesian.

### Tokens

All tokens go into `@theme` in `web/styles/tokens.css`. A row that names another
token must reference it, so each value keeps one definition.

| Colour token | Light | Dark | Use |
|---|---|---|---|
| `--color-phone-field` | `#5b35f0` | `#251a5c` | header, filter row, status card |
| `--color-on-phone-field` | `#ffffff` | `#ffffff` | text, icons and focus ring on the field and the card |
| `--color-on-phone-field-muted` | `#e6e0ff` | `#c9bdff` | second lines on the field and the card |
| `--color-on-phone-field-live` | `#4ade80` | `#4ade80` | the healthy dot |
| `--color-phone-field-selected` | `#4a27d6` | `#33257a` | the selected filter |
| `--color-phone-field-action` | `#ffffff` | `#ffffff` | the New work disc |
| `--color-on-phone-field-action` | `#4a27d6` | `#4a27d6` | its icon |
| `--color-phone-sheet` | `#ffffff` | `#13101f` | the content sheet and the dock |
| `--color-phone-soft` | `#f1eefc` | `#211c35` | composer, Work Item chip, read disc, inline code |
| `--color-phone-composer-line` | `#8d83b3` | `#7468a6` | the composer's 1.5px edge |
| `--color-phone-accent` | `#5b35f0` | `#a894ff` | "Foreman", day names, new counts, chip label |
| `--color-phone-action` | `#5b35f0` | `#7256ff` | Send when it can send |
| `--color-bubble` | `--color-phone-action` | same | the Operator's message, the unread disc |
| `--color-on-bubble` | `--color-on-accent` | same | their text |
| `--color-phone-attn` | `--color-attn-dot` | `#38260a` | the "Needs you" block |
| `--color-on-phone-attn` | `--color-on-attn` | `#fcd58a` | its text |
| `--color-bottom-nav` | `#19142e` | `#2c2350` | the navigation pill, "New activity" |
| `--color-on-bottom-nav` | `#c3bbdf` | `#c3b9ea` | its other pages |
| `--color-bottom-nav-current` | `#ffffff` | `#ffffff` | the current page's pill |
| `--color-on-bottom-nav-current` | `#19142e` | `#19142e` | its text |
| `--color-status-idle` | `#19142e` | `#2a2342` | the card while waiting, stopping or reconnecting |
| `--color-status-ring` | `#b7a5ff` | `#8d77f5` | the inner rings |
| `--color-status-core-idle` | `#a89fc9` | `#a89fc9` | the drum's centre in those three states |

| Other token | Value |
|---|---|
| `--spacing-phone-header` | 58px |
| `--spacing-phone-filter` | 44px |
| `--spacing-phone-composer` | 52px |
| `--spacing-bottom-nav` | 62px |
| `--spacing-status-card` | 118px, the least height |
| `--spacing-status-card-compact` | 44px |
| `--spacing-drum` | 96px |
| `--spacing-touch` | 40px |
| `--radius-phone-sheet` | 26px (sheet, status card, composer) |
| `--radius-bubble`, `--radius-bubble-tail` | 22px, 6px |
| `--duration-ring` | 1800ms |
| `--z-bottom-nav` | 3, above `--z-sticky` and below `--z-popover` |
| `--font-display` | "Bricolage Grotesque Variable", then `--font-sans` |

| Type token | Size / line / weight / tracking | Font | Use |
|---|---|---|---|
| `--text-phone-factory` | 25px / 1.1 / 700 / -0.03em | display | factory name |
| `--text-phone-status` | 24px / 1.12 / 700 / -0.025em | display | the card's main line |
| `--text-phone-title` | 18px / 1.1 / 700 / -0.02em | display | thread name in the header |
| `--text-phone-heading` | 17px / 1.2 / 700 / -0.01em | display | "Foreman", "Needs you" |
| `--text-phone-day` | 15px / 1.2 / 700 | display | day names |
| `--text-phone-row` | 16px / 1.32 / 600 / -0.01em | sans | a post's title, `--font-weight-unread` when unread |
| `--text-phone-message` | 16px / 1.52 / 400 | sans | messages and fields |
| `--text-phone-nav` | 11.5px / 1.4 / 600 | sans | navigation words |

- Text, secondary text, hairlines and stage colours on the sheet use today's
  tokens: `text`, `muted`, `line`, `building`, `building-soft`. Today's tokens do
  not change, so desktop does not change.
- The other small sizes use the existing roles: `tab`, `control`, `meta`,
  `caption`, `label`.
- `c-gema.html` is the reference for any measurement that is not in these tables.
  Add a token for such a value. If the file and a table disagree, the table wins.
- The font comes from `@fontsource-variable/bricolage-grotesque` (OFL licence,
  45 KB for Latin, weight axis only). It is self-hosted, like Geist.
- Every text pair in the mockups measures 4.5:1 or better in both themes.
  Disabled controls are not in that check. The composer's edge, the healthy dot,
  the amber badge and the rings measure 3:1 or better.

### Where solid amber appears

"Solid amber" is a fill in `attn-dot` or `phone-attn`.

| Place | On a phone | Waits on the Operator? |
|---|---|---|
| "Needs you" block in the list | new as a solid block | yes, each row opens what waits |
| Count of Definition problems on Configure | as today | yes, the menu leads to the problems |
| Inbox and factory counts in the drawer | as today | yes |
| Inbox group dot, budget bar from 80% | as today | yes, as DESIGN.md already allows |

- The "Needs you" block is the **only new** solid amber, and the only amber
  **block**. The Configure count also stays solid amber, because the request
  keeps every existing attention mark.
- Counts in the bottom navigation are never amber.
- "Needs you" and "Offer waiting" on a post keep an amber text and edge, without
  a solid fill.

### How the main action stays clear on violet

- **On the violet field**, the main action is white. The New work disc is the
  only filled disc there while health is good. No action on the field is violet.
- **On the sheet**, a violet disc with an icon means Send, and nothing else. It is
  unfilled while there is nothing to send.
- **Stop** is a disc in `text` with an icon in `phone-sheet`, so it does not
  compete with the violet card above it.
- **Violet shapes that are not actions** never hold an icon alone. The bubble
  holds text. The unread disc holds a number, and it is part of its row's link.
  The status card holds words and rings, and it has no button.
- **Buttons in cards** (Create Work Item, Approve Spec) keep their present ink
  fill.
- **"New activity"** changes from violet to the ink of the navigation on a phone,
  so it does not look like Send.
- **Keyboard focus** on the field and the card is a white ring. A violet ring
  would be invisible there.
- **Bad health** is a red alert icon on a disc in `phone-sheet`. Red directly on
  the violet field measures only 1.2:1.

### Directions considered and not chosen

The Operator chose from three directions. Commit
[`55e1fd2`](https://github.com/alwisofwan1/nakara/tree/55e1fd2aa10d6dd035da7a966d558ff7b5f9b33d/docs/design/phone)
holds the mockups of the other two.

- **A · Lini.** Threads as stations on one line, the status card as a route map in
  the message flow. It kept the most DESIGN.md rules and stood closest to the
  desktop. Not chosen: it is the least bold, and its card scrolls away with the
  messages.
- **B · Surat Kerja.** A ledger on form paper, the status card as a printed job
  slip. It was the most unusual and needed no new font. Not chosen: it is dense
  and technical, and its card also scrolls away.

## Product behavior

### Header

1. Phone factory pages show one header row and no top bar. The row holds: menu,
   factory name (cut with "…"), search, Configure, New work, health dot. It is 58px
   high. A paused factory shows "Paused" under its name.
2. An open thread replaces that row with: back, title on one line, "Read-only ·
   $4.10 of $100.00 today" under it, and a "⋯" thread menu. An archived
   Conversation adds "Archived" to the second line. Without a cap, the line says
   "$4.10 today". At Home it has no budget part.
3. A Work Item thread uses the same header. Its second line holds the status and
   the budget. Its "⋯" menu holds Details, Open as a page and Cancel.
4. In an open thread, the health button shows only while health is bad, so a
   problem is never hidden.
5. Pages without a factory in their path (Home's feed, Inbox, Runs, Setup,
   Settings, item and run pages) keep today's top bar and header. Home's open
   Conversation uses the thread layout.

### Bottom navigation

6. It is a pill, 62px high, 10px from the left, right and bottom edges. It holds
   Threads, Activity, Agents and Automations, each with an icon and a word. It
   never scrolls sideways.
7. Counts stay as today: open Work Items on Threads, the number of Agents, the
   number of Automations. A zero or unknown count shows nothing. Counts are
   plain, not amber.
8. The current page has `aria-current="page"`. An agent's own page marks Agents.
   A Configure page marks no item in the navigation. It marks the Configure
   button instead.
9. It shows on every factory page, Configure pages included. It hides when a
   thread is open, and when the keyboard is open.
10. It adds `env(safe-area-inset-bottom)` below its items. Header, navigation and
    composer also respect the left and right insets.

### Configure

11. The sliders button in the header opens today's Configure menu: Blueprint,
    Connectors, Definition, Lessons, Settings. Its name is "Configure".
12. The amber count of Definition problems shows on the button and on the
    Definition entry. The Connectors count stays in the menu.

### Thread

13. The Operator's message is a bubble at the right, at most 84% wide. Its time
    is under it. "You" becomes a visually hidden label. "via …" stays visible
    beside the time.
14. The Foreman's answer uses the full width, with name, time and its "⋯" menu
    above it. It has no avatar column. At Home the factory tag stays.
15. The tools of a stored answer become one line: "Used Files ×3, Work Items".
    Desktop keeps its chips.
16. Reports, command answers, Automation events, event lines, Work Item cards,
    offers, offered actions, the draft card, files and the "New" line all stay,
    at full width.
17. A short thread starts directly under the header. A long thread opens at its
    newest message, or at the "New" line if unread messages exist. The thread
    follows new text while the Operator is at its foot. Else it shows "New
    activity".
18. In a Work Item thread, the Operator's messages are bubbles. Agent messages,
    run cards and ask cards keep their look and use the full width.

### Composer

19. At rest it is one row, 52px high: attach, field, Send. It is always
    at the foot of the screen, also in a short thread.
20. The field grows with its text up to the lower of `--spacing-composer-max` and
    30% of the visible height. It then scrolls inside. The buttons move to a row
    under the text from the second line on.
21. In the list, focus or text opens the full form: "Ask" and "New work", and in
    New work mode the "Repository, Budget, Spec…" button. An empty field that
    loses focus closes the form. New work mode stays selected and visible.
22. Stop takes the place of Send while the Foreman answers, as today. Enter still
    sends a follow-up.
23. The "+ Work Item" chip stands above the thread's composer. Its accessible
    name is "Make a Work Item from this thread". It is disabled while the Foreman
    answers, and hidden while the keyboard is open.
24. Field text is 16px on a phone, so iOS does not zoom.

### Rename

25. "Rename" in the "⋯" menu turns the title into a field with **Save** and
    **Cancel** buttons. Enter and Escape still work.

### Stacking

26. From bottom to top of the screen: keyboard, safe area, navigation (list only),
    composer, status card (thread only), Work Item chip (thread only), content.
    They stand 8px apart. None covers another. The dock behind them is opaque, in
    the colour of the sheet, so no row shows between the pills.
27. Toasts sit above the highest docked element. The newest toast is fully
    visible at 360 by 640px, also with the keyboard open. The toast stack scrolls
    inside when it does not fit between header and dock.
28. With the keyboard open, the status card shrinks to one 44px line without
    rings: the main line and the elapsed time.
29. Menus and dialogs open above the navigation. The @mention list opens above
    the composer and stays under the header.

### Where every action goes

| Action today | New place on a phone |
|---|---|
| Open the drawer (Home, Inbox, Runs, factories, theme, Connectors, Settings) | Menu button in the header. In a thread: back, then menu |
| Search or jump to | Header button. In a thread: "⋯", then Search |
| New work dialog | Header "+". In a thread: "⋯", then New work |
| Health panel and Setup | Health dot in the header. In a thread: shown when bad |
| Threads, Activity, Agents, Automations | Bottom navigation |
| Blueprint, Connectors, Definition, Lessons, Settings | Configure button in the header |
| Filter All, Work Items, Conversations, Archived | Filter row in the violet field. At 390px and wider, each filter shows its count if the four counts have at most 7 digits together. Else only the selected one does. The accessible names keep every count |
| Open or fold Needs you, open an item from it | The amber block at the top of the list |
| Open a thread, open a day's done items, load older posts, New activity | In the list, as today |
| Delete all archived | Archived filter, as today |
| Ask, New work, "Repository, Budget, Spec…", @mention, /report, paste | List composer |
| Back to Threads or Home | Back arrow in the thread header |
| Rename | "⋯", then Rename |
| Archive or Unarchive | "⋯", then Archive or Unarchive |
| Delete permanently (archived only) | "⋯", then Delete permanently, with today's dialog |
| Make a Work Item from this thread | "+ Work Item" chip, or /work |
| Make it a Work Item (one answer) | The answer's "⋯", and its offer button |
| Create or discard a draft, offered actions, Work Item card actions | In the thread, as today |
| Reply, @mention, attach, remove a file, open a file | Thread composer and messages |
| Send, Stop | Right end of the composer |
| Work Item: Details, Open as a page, Cancel | The thread's "⋯" |
| Work Item: pull request link, stage | Details, and one line under the header |
| Work Item: answer, approve, retry, raise budget, verify | Ask and action cards above the composer, as today |
| Work Item: show earlier messages, open a run, mention an agent | In the thread and composer, as today |

## Technical design

### One phone switch

- `web/styles/shell.css` sets `--is-phone: 0` on `:root`, and `1` inside
  `@variant max-drawer`.
- `web/app/phone.ts` exports `usePhone()`. It reads `--is-phone` and updates on
  `resize`. The breakpoint keeps one definition, in CSS.
- Components use `usePhone()` only where the markup differs. All other changes
  are CSS inside `@variant max-drawer`.
- The `@media (max-width: 700px)` rules in eight stylesheets stay as they are.
  They act inside the phone range and concern other pages.

### Pure functions

| File | Function | Decides |
|---|---|---|
| `web/app/phone-layout.ts` | `showBottomNav({ factoryPage, threadOpen, keyboardOpen })` | navigation shown |
| | `keyboardOpen({ editing, visibleHeight, fullHeight })` | true when a field has focus and more than 120px of height is gone |
| | `navCount(count)` | the count, or nothing for 0 and unknown |
| | `healthInThread(tone)` | health button in a thread |
| | `showFilterCounts({ width, digits })` | every count, or only the selected one |
| | `configureMark({ configPage, problems })` | current mark and amber count |
| `web/features/threads/foreman-status.ts` | `foremanStatus(input)` | the card's state, by the table above |
| | `lastChange(previous, next)` | `"tool"`, `"text"` or `null` between two deltas |
| | `elapsed(startedAt, now)` | "0:42", never below 0:00 |
| | `ringCount(tools)` | 0 to 4 |
| | `cardSize({ status, keyboardOpen })` | hidden, compact or full card |
| `web/features/threads/tools.ts` | `toolNoun(tool)` | the noun |
| `web/features/threads/composer-layout.ts` | `composerExpanded({ focused, text, files, mode })` | full form or one row |
| | `workChip({ answering, pending, keyboardOpen })` | hidden, disabled or enabled |
| `web/features/threads/thread-menu.ts` | `threadMenu({ kind, archived, closed })` | the entries of "⋯" |

```ts
export type ForemanStatus =
  | { kind: "hidden" }
  | { kind: "reconnecting"; lastEventAt: number; tools: string[] }
  | { kind: "stopping" | "waiting"; since: string; factory: string }
  | { kind: "working" | "writing"; since: string; factory: string; tools: string[] };

export function foremanStatus(input: {
  turns: readonly ConversationTurnDto[];
  delta: ConversationDeltaDto | null;
  last: "tool" | "text" | null;
  live: LiveState;
  stopAccepted: boolean;
  lastEventAt: number;
}): ForemanStatus;
```

"No detail" is `working` with an empty `tools`.

### Files to change

- `web/index.html`: the viewport content becomes `width=device-width,
  initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content`.
- `web/app/shell.tsx`: on a phone factory page, render `PhoneHeader` in place of
  the top bar and `ChannelHeader`, and render `BottomNav`. The drawer, palette,
  Health and New work dialog keep their components.
- `web/app/channel-header.tsx`: export the queries behind the counts and
  `ConfigureMenu`, so `BottomNav` and `PhoneHeader` reuse them. Do not copy them.
- `web/app/live-events.ts`: expose the time of the last event for "Last update".
- `web/features/threads/conversation-thread.tsx`: the phone header, the "⋯" menu,
  the chip, the one-line tools and the status card. The card replaces "Foreman is
  thinking" on a phone only.
- `web/features/threads/conversation-title-view.tsx`: Save and Cancel on a phone.
- `web/features/threads/threads.tsx`, `web/features/home/home.tsx`,
  `web/features/item/composer.tsx`: the growing composer (`field-sizing: content`
  is already in use in `.ask-answer`).
- `web/features/item/thread-header.tsx`, `web/features/threads/threads.tsx`
  (`ThreadPanel`): the Work Item thread header.
- `web/styles/`: `tokens.css`, `shell.css`, `threads.css`, `conversation.css`,
  `composer.css`, `item.css`, `controls.css` (toast), `offered-actions.css`, and
  new `bottom-nav.css` and `foreman-status.css`.
- `tests/server.ts`: the fake Foreman leaves its turn `queued` while it streams.
  It must call `store.markRunStarted`, so tests see the real `running` state. Its
  stop check must accept `running`.
- `DESIGN.md` and two lines in `PRODUCT.md`, with the wording below.
- `package.json` and `web/style.css`: the Bricolage Grotesque font.

### Thread layout on a phone

- The open thread is a column of the visible height: header, scroller, foot. This
  is the Work Item pattern (F10), now for Conversations too.
- `ConversationPanel` uses `useStickInElement` on a phone. Desktop scrolling does
  not change.
- The column's height is `calc(100dvh - var(--keyboard-inset, 0px))`. A hook sets
  `--keyboard-inset` from `window.visualViewport` for iOS, which ignores
  `interactive-widget`. On Android the value is 0.
- `fullHeight` for `keyboardOpen` is the greatest visible height seen at the
  current width. A phone turned while the keyboard is open has not shown that
  height yet: until the keyboard closes, it is estimated from the old width
  (`screenWithoutKeyboard`).

### Navigation, composer and toast

- One `ResizeObserver` hook writes `--dock-height` on the root: the height of
  everything docked at the bottom (navigation, composer, chip, docked card).
- `.toast-viewport` on a phone uses `bottom: calc(var(--dock-height) +
  var(--keyboard-inset))`. Its height limit is the visible height minus header
  and dock.
- `--toast-space` (`web/app/toast.tsx`) keeps its meaning. The phone thread's
  scroller also adds it as padding, because the window no longer scrolls there.
- Every other factory page gets a bottom padding of `--dock-height`, so its last
  row can scroll clear of the navigation.

### DESIGN.md: rules that change

The implementation PR copies this wording into `DESIGN.md`. Each change applies
only **on a phone**, below `--breakpoint-drawer`. The desktop rule stays in place
beside it. By approving this Spec, the Operator approves these texts.

| Rule today | Phone wording to add |
|---|---|
| **Primary**: Foreman Violet is "Never a fill for large areas." | "On a phone, violet is also a surface: `phone-field` fills the header, the filter row and the Foreman status card, and `bubble` fills the Operator's messages. Everything on the field uses `on-phone-field`, `on-phone-field-muted` or `on-phone-field-live`; its focus ring is `on-phone-field`." |
| **The One Violet Fill Rule** and its Don't: `accent-btn` fills at most one action per view | "On a phone, count actions, not surfaces. The field, the status card, bubbles and unread discs are not actions and never hold an icon alone. On the sheet, `phone-action` fills one action: Send, only while it can send. On the field, the one filled action is New work, in `phone-field-action`. No action on the field is violet." |
| **Waiting Amber**: `attn-soft` for the needs-you post and ask cards, `attn-dot` for badges, dots and the budget bar | "On a phone, the Needs you block above the list fills with `phone-attn`, with text in `on-phone-attn`. It is the only amber block. Ask cards keep `attn-soft`." |
| **The One Alarm Rule** | No change. It applies on a phone word for word. |
| **Display Font**: "none. Product UI; the sans carries every level." | "On a phone, `--font-display` (Bricolage Grotesque) carries the factory name, the thread name, the status card's main line, 'Foreman', 'Needs you' and day names. Never messages, buttons, fields or navigation. Desktop has no display font." |
| **The No-New-Size Rule**: "The roles above are the whole scale." | "The phone roles (`phone-factory`, `phone-status`, `phone-title`, `phone-heading`, `phone-day`, `phone-row`, `phone-message`, `phone-nav`) complete the scale. They are used only on a phone. Fields use `phone-message`, because iOS zooms the page for a field below 16px." |
| **Motion**: "The live dot pulses and the log cursor blinks; nothing else loops." | "On a phone, the outer ring of the status card also breathes while the Foreman works, in `scale` and `opacity`, over `--duration-ring`. Nothing else loops. Reduced motion holds it still." |
| **Layout**, `--breakpoint-drawer` row, and "No horizontal scroll at 390px" | "Below it is the phone layout: one header, a bottom navigation, and a thread that fills the screen. The smallest supported viewport is 360 by 640px, with no horizontal scroll." The Do rule changes from "at 390px wide" to "at 390px and 360px wide". |
| **Top bar**: "On a phone only the dot shows." | "On a phone, factory pages have no top bar. The header holds the health dot in `on-phone-field-live`. When something is wrong, it is a `bad` alert icon on a `phone-sheet` disc, and its name says the problem. An open thread shows it only then." |
| **Channel header**: one row with tabs and Configure; it scrolls away while a thread is open | "On a phone, the header is one `phone-header` row on `phone-field`: menu, factory name, search, Configure, New work, health. It has no tabs. An open thread replaces it with back, title, one line of facts and a '⋯' menu." |
| **Channel tabs**: "Horizontally scrollable with no visible scrollbar." | "On a phone, the tabs are the bottom navigation: a `bottom-nav` pill with Threads, Activity, Agents and Automations, each an icon, a word and a plain count. The current page is a `bottom-nav-current` pill. It never scrolls. It hides in an open thread and while the keyboard is open." |
| **Mobile**: "a menu button in the top bar opens it" | "a menu button in the header opens it". The drawer does not change. |
| **Message**: an avatar tile, name, time and text, for every author | "On a phone, the Operator's message is a `bubble` at the right, at most 84% wide, `radius-bubble` with a `radius-bubble-tail` corner, its time below. The Foreman's answer has no avatar and uses the full width under its name. Agents in a Work Item keep their avatar." |
| **Composer**: `composer-min` to `composer-max`, `line2` border, `rounded-card` | "On a phone, the composer is a `phone-composer` pill in `phone-soft` with a `phone-composer-line` edge. It grows to the lower of `composer-max` and 30% of the visible height. Send becomes Stop while the Foreman answers." |
| **Corner Style**: `card` for the composer | "On a phone, `phone-sheet` for the content sheet, the status card and the composer." |
| **The Tinted-Surface Rule** lists `attn-soft`, `accent-soft`, `chrome`, `hover` | Add `phone-soft` to the list. |
| **Fonts and icons**: "Geist and Geist Mono are self-hosted" | "Geist, Geist Mono and Bricolage Grotesque are self-hosted". |
| **Layers** | Add `--z-bottom-nav`, "the phone's bottom navigation and docked composer". |

Two more additions:

- A new component section, **Foreman status card**: the state table, the ring
  limit and the sentence "It never says that a tool is running now or has ended,
  because the server does not send that."
- A new row in the deviation table: the phone layout deviates from the mockup
  `foundry-workspace.html`, with `docs/design/phone/c-gema.html` as its source.

Rules that C keeps on a phone: One Alarm, Word-and-Colour, 4.5:1 text,
Copyable-Is-Mono, Flat-At-Rest, no gradient, no glow, no blur, no sparkle icon in
new parts, no overshoot, animation of `opacity` and transforms only.

`PRODUCT.md` also states 390px, in lines 55 and 134. Both become "360px".

## Decisions

| Decision | Options | Chosen | Why |
|---|---|---|---|
| **Q1. Visual direction** | A · Lini, B · Surat Kerja, C · Gema | **C** (Operator, 2026-12-26) | The boldest of the three. Its card stays docked beside Stop, and its rings follow real data. Its price: the most DESIGN.md changes, one font, and the greatest distance from the desktop. |
| **Q2. The tool's target on the card** | in this PR, later | **later** (Operator, 2026-12-26) | The card is useful without it. S1 needs a parser and fixtures for each harness. |
| Where the phone begins | 700px, 900px, a new width | 900px, shown to the Operator | The shell already becomes a drawer there. A second width would create a third layout. |
| Configure | a fifth navigation item, the drawer, a header button | header button | The request names four items. The drawer would hide the problem count. |
| Navigation in a thread | always, hidden | hidden | The thread needs the height, and Back is one tap. |
| Navigation on Inbox, Runs, Home | shown for the last factory, hidden | hidden | Its four pages belong to one factory. A guessed factory could be wrong. |
| Counts | amber badges, plain numbers | plain numbers | Amber means "waits on you". These counts do not. |
| "Now reading …" on the card | present tense, noun with "latest" | noun | The server does not say when a tool ends. |
| Stop | on the card, in the composer | in the composer | One place for Stop, as today. |
| Unread disc, field and card in violet | recolour them, or keep them and define what an action looks like | keep and define | The Operator chose this look. An action is told by its icon and its place. |
| Solid amber on the Configure count | remove it, or keep it | keep | It is an existing attention mark, and it leads to something the Operator can fix. |
| Thread scrolling | the window, the thread | the thread | It fixes F3 and matches the Work Item thread. |

## Assumptions

- **A1.** (Shown to the Operator, no objection.) The smallest supported viewport is
  360 by 640px. No file states one. `PRODUCT.md`, `DESIGN.md` and most tests use
  390px. `tests/settings.spec.ts:241` uses 360px as a proxy for wider phone fonts.
- **A2.** (Shown to the Operator, no objection.) Every viewport below 900px gets the
  phone layout, small tablets and narrow browser windows included. Messages keep
  their 680px limit and stand centred.
- **A3.** The Work Item thread is part of "layar thread". Its cards keep their
  content and order.
- **A4.** UI words stay English.
- **A5.** One PR delivers all four scope items. A half-changed phone layout would
  be worse than today's.
- **A6.** Touch targets on the changed phone parts are at least 40px. The health
  button is 32px wide, the least that `PRODUCT.md` allows, so the factory name
  keeps its room.

## Out of scope

- The content of Activity, Agents, Automations and the Configure pages. A second
  Work Item extends the style to the first three.
- Any desktop change, including DESIGN.md's desktop rules.
- S1, S2 and S3 (Q2).
- An Inbox mark on the menu button, swipe gestures, an installable app, and
  push notifications.
- Pages without a factory in their path, except Home's open Conversation.

## Validation criteria

Commands: `npm run ci:checks`, then `npx playwright test`. New Playwright tests
go in `tests/phone.spec.ts`. New unit tests stand beside their files in `web/`
and run with `npm run test:web`.

### No horizontal scroll

- [ ] **V1.** Playwright "no phone page scrolls sideways": at 390 by 844 and 360
  by 640, for the list, a Conversation, a Work Item thread, Home, Activity,
  Agents, Automations and all five Configure pages. The fixtures hold a 200
  character title, a 120 character word without breaks, a long path in code, a
  wide table and a long factory name. The test scrolls each row into view. It
  sets `scrollLeft` to 1000, reads back 0, and checks `scrollWidth <=
  clientWidth`. Code blocks and tables scroll inside themselves.
- [ ] **V2.** The same test checks that all four navigation labels are complete:
  each label's `scrollWidth <= clientWidth`.

### Every action still works

Each test clicks an enabled control at 390 by 844 and checks the changed state.

- [ ] **V3.** "bottom navigation": click each item, check URL and
  `aria-current`. Check the counts against the API.
- [ ] **V4.** "Configure": open each of the five pages from the button. With a
  Definition problem, the button and the entry show its count.
- [ ] **V5.** "thread menu": rename with Save, rename with Cancel, archive,
  unarchive, delete an archived Conversation, Search, New work. Reload after
  rename and archive, and check that the change is stored.
- [ ] **V6.** "thread": back, "+ Work Item" (a `/work` message appears), make a
  draft and create it, attach and remove a file, send with a file, stop a running
  answer.
- [ ] **V7.** "list composer": ask, switch to New work, open the dialog with its
  text, start a Work Item.
- [ ] **V8.** "Work Item thread": Details, Open as a page, Cancel, answer a
  question, mention an agent, send.
- [ ] **V9.** "header": drawer, palette, New work and health panel open. In a
  thread with bad health, the health button shows and opens.

### Show and hide

- [ ] **V10.** Unit tests cover the shown and the hidden case of every function
  in "Pure functions".
- [ ] **V11.** `foreman-status.test.ts` has one test per row of the state table.
  It also covers: a delta before the turn refetch, a delta of an ended turn, a
  reconnect snapshot with text, a clock behind the server, two factories at Home,
  and a repeated tool.
- [ ] **V12.** `tools.test.ts` covers each noun, a Connector tool and an unknown
  tool.
- [ ] **V13.** Playwright "keyboard": focus the composer, shrink the viewport by
  300px. The navigation hides, and the composer's bottom edge is the viewport's
  bottom edge. Restore the height, and the navigation returns.

### The status card

- [ ] **V14.** Playwright "Foreman status": ask, then see waiting or working, a
  tool noun, "Writing the answer", and no card after the answer is stored.
- [ ] **V15.** "stop": press Stop while text streams. The card goes, and the
  message says "Stopped by you".
- [ ] **V16.** "failure": a failed turn leaves no card and one failure line.
- [ ] **V17.** "reconnect": block `/api/events` with a fake clock past 35s. The
  card says "Reconnecting". Unblock it, and the card returns to the true state.
- [ ] **V18.** With `reducedMotion: "reduce"`,
  `document.getAnimations()` returns no running animation while the Foreman
  works. Without it, the animations change only `opacity` and transforms.
- [ ] **V19.** The card has `role="status"` and announces a state change once.
  The elapsed time is `aria-hidden`, so it is not read every second.

### Nothing covers anything

- [ ] **V20.** Playwright "stacking" at 360 by 640: a list with three toasts, and
  a working thread with three toasts, five attached files and long text. The
  boxes of header, content, card, chip, composer, navigation and newest toast do
  not overlap. Click Send or Stop, a navigation item and a toast's Dismiss while
  a toast is still visible, and check each result.
- [ ] **V21.** The last list row and the last message can scroll fully above the
  dock, with and without toasts.
- [ ] **V22.** With a stubbed bottom inset of 34px, no navigation item is inside
  the inset.

### Desktop does not change

- [ ] **V23.** Take screenshots at 1440 by 900 and 900 by 800 before and after, in
  both themes, with long-content fixtures. Pages: the list, a Conversation, a
  streaming Conversation, a Work Item thread, Home, Activity and Agents. With
  times masked, the images are pixel-identical. The images go to the PR as
  evidence, not into the repository (ADR 0001).
- [ ] **V24.** At 900px the bottom navigation, status card and phone header are
  not in the page. At 899px they are.

### Look and tokens

- [ ] **V25.** Visual proof in the PR: before and after screenshots at 390px, light
  and dark, of the list, an open thread and the Foreman at work, plus desktop.
  Add a video of the Foreman at work, from question to stored answer, and a
  second one with reduced motion.
- [ ] **V26.** The after screenshots stand beside these files from
  `docs/design/phone/`, and match them in structure, colour and shape:
  - list: `c-gema-list-light.png`, `c-gema-list-dark.png`;
  - open thread: `c-gema-thread-light.png`, `c-gema-thread-dark.png`;
  - Foreman at work: `c-gema-working-light.png`, `c-gema-working-dark.png`;
  - typing: `c-gema-composing-light.png`, `c-gema-composing-dark.png`;
  - card states and header with a problem: `c-gema-states-light.png`,
    `c-gema-states-dark.png`.

  The PR lists each deliberate difference.
- [ ] **V27.** Text contrast is at least 4.5:1 in both themes on the changed
  screens. The composer's edge, the health mark, the amber count and the focus
  ring on the field have at least 3:1.
- [ ] **V28.** `npm run check` passes, so no colour literal stands outside
  `@theme`. The new tokens are in `tokens.css` and in DESIGN.md with
  equal values. Each text in "DESIGN.md: rules that change" is in DESIGN.md.
- [ ] **V29.** The PR lists the existing tests it changed and why. Expected:
  `tests/mobile.spec.ts`, `tests/shell.spec.ts`,
  `tests/threads-conversations.spec.ts`, `tests/thread-header.spec.ts` and
  `tests/agent-voices.spec.ts`. Tests at 1440px stay unchanged.
- [ ] **V30.** Playwright "amber": on the list, a thread and the four navigation
  pages, collect each visible element whose background is `attn-dot` or
  `phone-attn`. Each one is in the table "Where solid amber appears".
- [ ] **V31.** Playwright "main action": with an empty composer, no button on the
  sheet's dock has the `phone-action` fill. With text, only Send has it. While
  the Foreman answers, Stop has the `text` fill.
