# Feed hygiene: auto-title, archive, unread, Needs you first (#183)

> **Status: APPROVED by the Operator (2026-12-19).** The proposed answer to
> each [open question](#open-questions) (Q1–Q12) stands as the decision.
> Slice 1 is narrowed (see [Slice 1](#slice-1-auto-title-and-rename)): the
> auto-title runs only for a Foreman on the claude harness whose answer ran
> in a container.

## Summary

The Threads feed of a Factory and the Home feed read like a log today:

- A Conversation's title is its first message ("halo", "Hi").
- Every Conversation row repeats "Conversation · read-only".
- Up to 200 closed Work Items push the live ones down.
- Nothing marks what the Operator has not read.

This work makes the feed scannable by title alone (the "Done when" of #183).
It has four parts, delivered as four slices:

1. **Auto-title and rename** a Conversation.
2. **Feed order and rows:** Needs you pinned first, then active, then done
   collapsed by day; "read-only" only in the thread header.
3. **Archive:** manual archive, auto-archive after N days, an Archived filter,
   and Conversations in ⌘K.
4. **Unread:** a "New" line in the thread and an unread count per Factory in
   the sidebar.

Part of Epic #185 (the Foreman as a chat bot) and Epic #171 (production-grade
Conversations). ADR 0007 stays in force: a Conversation stays read-only, and
nothing in this work starts a Work Item.

## How the area works today

- **Storage.** `conversations` (migration 027) has `id`, `factory_id` (NULL:
  Home), `title`, `created_at`, `updated_at`, `last_message_id`.
  `conversation_messages` has `author` (`operator` | `foreman` | `nakara`),
  `body`, `meta` (JSON; an answer's `meta.offer` is a Work Item offer).
  `work_items.conversation_id` (migration 028) links a Work Item to the
  Conversation it came from.
- **Title.** `ConversationRepository.start()` (`src/db/conversations.ts`) sets
  the title to `conversationTitle(body)`: the first line of the first message,
  cut to 120 characters. `post()` (daily digest, `/report`, Automation
  `conversation` action) sets a given title.
- **Feeds.** `readFeed()` (`src/web/conversations.ts:201`) returns the 100
  Conversations with the newest `last_message_id`. `readThreads()`
  (`src/web/thread.ts:80`) returns all open Work Items plus the 200 newest
  closed ones (`CLOSED_LIMIT`, `src/web/items.ts:389`).
- **Feed UI.** `feedEntries()` (`web/features/threads/threads.tsx:96`) merges
  Work Items and Conversations, sorted by `createdAt`, **oldest first**, and
  groups them by day. The page scrolls to the bottom, so the newest post sits
  beside the composer. A Segmented filter shows All / Work Items /
  Conversations. Home (`web/features/home/home.tsx`) shows only Conversations.
- **Rows.** `ConversationPost` (`web/features/threads/conversation-thread.tsx:108`)
  shows the tag "Conversation · read-only" and one `→ #id` tag per Work Item
  made. The thread header (`ConversationPanel`) already shows a "Read-only"
  pill.
- **Answers.** `ConversationRunner.run()`
  (`src/orchestrator/conversation-runner.ts:306`) runs one Conversation Turn
  with `def.foreman.conversation?.model ?? def.foreman.harness.model` (the
  `conversation` chat-model setting from #168) and adds the Foreman's message.
  The turn's cost is a `runs` row with `conversation_id` and `factory_id`; the
  Daily Budget reads it (`dailySpend()`, `src/orchestrator/daily-budget.ts:20`).
- **Sidebar.** `FactoryRow` (`web/app/sidebar.tsx:41`) shows one badge: the
  count of Inbox entries waiting in that Factory. The rail's Home link has no
  badge.
- **⌘K.** `useResults()` (`web/app/palette.tsx:59`) searches Factories, Work
  Items and Agents in the client. It does not search Conversations.
- **Instance settings.** Stored in `kv` (`src/db/instance-settings.ts`,
  `settings:concurrency`), served by `GET /api/settings` and
  `PUT /api/settings/concurrency` (`src/web/api.ts:1060`), edited on
  `web/routes/settings.tsx`.

## Data model (migration 031)

Add migration `src/db/migrations/031-conversation-hygiene.ts`. It adds three
columns to `conversations`. Each column is droppable, so `down` drops them.

```sql
ALTER TABLE conversations ADD COLUMN title_source TEXT NOT NULL DEFAULT 'message'
  CHECK (title_source IN ('message', 'given', 'auto', 'operator'));
ALTER TABLE conversations ADD COLUMN archived_at TEXT;          -- NULL: not archived
ALTER TABLE conversations ADD COLUMN read_message_id INTEGER NOT NULL DEFAULT 0;
```

- `title_source`:
  - `message`: the title is the first line of the first message. Only these
    get an auto-title.
  - `given`: Nakara gave the title (`post()`: digest, `/report`, Automation).
  - `auto`: the chat model wrote the title.
  - `operator`: the Operator renamed it.
- Backfill in `up`:
  - `title_source = 'given'` where the first message's author is `nakara`.
  - `read_message_id = last_message_id` for every row, so no existing
    Conversation shows as unread after the upgrade.
- Update the `Conversation` interface in `src/db/conversations.ts` with the
  three fields.

## Slice 1: auto-title and rename

### Behavior

1. After the **first successful Foreman answer** in a Conversation whose
   `title_source` is `message`, Nakara asks the chat model for a title.
2. The title is in the language of the Operator's first message, at most
   60 characters, with no quotes, no Markdown and no final period.
3. When the title arrives, the feed row and the thread header show it live
   (the `conversation` and `conversations` change events already exist).
4. Nakara generates the title **once**. A later answer does not regenerate it.
5. When the title run fails, gives an empty title, or the Factory's Daily
   Budget holds new Runs, the first-line title stays. The thread gets no
   message about it. Nakara logs `conversation.title_failed` at warn.
6. The Operator renames a Conversation from the thread header: a "Rename"
   icon button turns the title into a text field. Enter saves. Escape
   cancels. An empty or unchanged value saves nothing.
7. A renamed Conversation (`operator`) never gets an auto-title, also when the
   rename happens before the first answer.
8. A Conversation with `title_source = 'given'` never gets an auto-title.
9. A Home Conversation gets its title from the first Foreman that answers. The
   title run is billed to that Foreman's Factory.
10. Conversations started from Slack or Telegram (#179) get an auto-title the
    same way.

### Technical design

- Add `ConversationRunner.title(turn, question, answer)` in
  `src/orchestrator/conversation-runner.ts`. `run()` calls it after the
  transaction that adds a successful Foreman message, only when the
  Conversation's `title_source` is `message` and this is the Conversation's
  first Foreman message. `run()` does not await it: the answer is not delayed.
- The title run:
  - Calls `runTurn()` with the same `harness`, `model`, `effort` and sandbox
    placement as the Conversation Turn (the `conversation` chat-model setting;
    default sonnet, medium).
  - Has no tools: `allowedTools: []`, `permissionMode: "dontAsk"`, no
    `mcpConfig`, `disallowedTools: NEVER`. It reads only the text in the
    prompt.
  - Uses a fixed system prompt file. The prompt holds the Operator's first
    message and the first answer, each cut to 2000 characters.
  - Has `idleTimeoutMs` of 60 000.
- Record the title run as a `runs` row: `conversation_id` set, `factory_id` of
  the answering Foreman, `role = 'title'`, status `running` at start and
  finished through `finishRun()`. Its cost counts toward the Daily Budget with
  no extra code.
- Exclude `role = 'title'` from `RunRepository.conversationTurns()` and
  `queuedConversationTurns()` (`src/db/runs.ts:228`), so the thread does not
  show "answering" during a title run and the scheduler never picks one up.
  The Runs page still lists it.
- Clean the model's output with a pure function `cleanTitle(text): string | null`
  (first non-empty line; strip surrounding quotes, Markdown marks and a final
  period; cut to 60 characters with `…`; null when empty).
- Add `ConversationRepository.setTitle(id, title, source)`. For `source =
  'auto'`, the UPDATE has `WHERE title_source = 'message'`, so a rename that
  lands during the title run wins.
- Add `PATCH /api/conversations/:id` with body `{ "title": string }` (trimmed,
  1 to 120 characters). It sets `title_source = 'operator'` and returns the
  Conversation. 404 when there is no such Conversation; 400 for an invalid
  title.
- **Narrowed scope (approved by the Operator):** the title run starts only
  for a Foreman on the claude harness (with `--tools ""`), and only when the
  answer ran in a container, with a fresh, empty home and only the model's
  credentials. Other harnesses, and answers that ran on the host, keep the
  first-line title. pi's `--no-tools` makes pi support possible later.

## Slice 2: feed order and rows

### Behavior (Factory Threads feed)

The feed has three sections, top to bottom (see Q1):

1. **Needs you** (pinned). Every open Work Item whose `needsYou.kind` is not
   `none`. Oldest first. The section heading shows the count. The section is
   absent when it is empty.
2. **Active.** Every other open Work Item and every Conversation that is not
   archived, grouped by day of **last activity**, newest day and newest post
   first. Last activity is: for a Conversation, its last message's
   `createdAt`; for a Work Item, its last reply (`thread.lastReplyAt`) or else
   its `createdAt`.
3. **Done.** Every complete or cancelled Work Item, grouped by the day it
   closed (`work_items.updated_at`), newest day first. Each day is **one
   collapsed row**: "<day label> · <n> done". Activating the row expands that
   day and shows its posts. The expanded state is not stored; a page load
   shows every day collapsed.

Other rules:

4. The page opens scrolled to the top. A selected post (URL `?item=` or
   `?conversation=`) is scrolled into view; when it is in a collapsed Done
   day, that day expands.
5. The filter (All / Work Items / Conversations) stays. It filters the posts
   inside each section. Slice 3 adds a fourth option, Archived.
6. The Home feed has no Work Items: it shows only the Active section, ordered
   by last activity, newest first.

### Behavior (rows and thread header)

7. A Conversation row no longer shows "Conversation · read-only". The thread
   header keeps its "Read-only" pill (it is already there) and is the only
   place that says it.
8. A Conversation row shows these tags, in this order, each only when true:
   - **Offer waiting**: an answer has an offer and no Work Item was made from
     this Conversation after that answer.
   - **Work Items made**: one `→ #id` tag per Work Item (exists today).
   - **Unread**: "<n> new" (added by slice 4).
9. The row keeps the reply faces, the reply count and "Last reply …".
10. A Conversation never goes in the Needs you section (see Q2).

### Technical design

- Server, `src/web/conversations.ts`:
  - Add `offerWaiting: boolean` to `ConversationSummaryDto`. Compute it in SQL
    in a new `ConversationRepository.offersWaiting(ids)`: the newest
    `foreman` message whose `json_extract(meta, '$.offer') IS NOT NULL` has a
    `created_at` later than the newest `work_items.created_at` with that
    `conversation_id` (or no such Work Item exists).
- Server, `src/web/items.ts`: add `closedAt: string | null` to the item view
  (`updated_at` when stage is `complete` or `cancelled`, else null).
- Client:
  - Replace `feedEntries()` with a pure function
    `feedSections(items, conversations, filter): { needsYou: Entry[];
    active: Day[]; done: Day[] }` in a new file
    `web/features/threads/feed.ts`, so vitest can test it without React.
  - `Threads` renders the three sections. Remove the scroll-to-bottom
    placement; keep the scroll-into-view of a selected post.
  - `ConversationPost`: remove the read-only tag; add the Offer waiting tag.
  - `Home` uses `feedSections(...).active`.

## Slice 3: archive

### Behavior

1. The thread panel bar has an **Archive** icon button. Archiving sets
   `archived_at` and the Conversation leaves the feed. The panel stays open
   and shows an "Archived" pill and an **Unarchive** button.
2. Unarchive clears `archived_at`. The Conversation returns to the feed.
3. A new Operator message in an archived Conversation (web, Slack or
   Telegram) unarchives it (see Q7).
4. **Auto-archive:** Nakara archives a Conversation when all of these are
   true:
   - It is not archived.
   - Its last message is older than N days.
   - No Work Item was made from it.
   - No answer in it has an offer (see Q6).
   - It has no queued or running Conversation Turn.
5. N is an instance setting, "Archive idle Conversations after N days", on the
   Settings page. Default 7. Range 0 to 365. 0 turns auto-archive off (see Q5).
6. Report Conversations (daily digest, `/report`) follow the same rule: they
   have no offer and no Work Item, so they auto-archive after N days.
7. The filter gets a fourth option, **Archived**. It lists the archived
   Conversations of this Factory (or of Home), newest archive first.
8. ⌘K gets a **Conversations** group. It searches Conversation titles in
   every Factory and Home, archived ones included. An archived result shows
   "Archived" in its detail. Selecting a result opens the Conversation in its
   feed's panel.
9. Work Items are not archived (see Q4).

### Technical design

- `ConversationRepository`:
  - `archive(id)`, `unarchive(id)`: set or clear `archived_at`, notify.
  - `feed(factoryId, limit, { archived })`: `archived = false` adds
    `AND archived_at IS NULL`; `archived = true` adds `AND archived_at IS NOT
    NULL ORDER BY archived_at DESC`.
  - `addMessage()`: when the author is `operator`, clear `archived_at` in the
    same transaction.
  - `archiveIdle(before: string): number[]`: one UPDATE with the rule from
    behavior 4; returns the archived ids; notifies each.
  - `search(q, limit)`: `title LIKE '%' || ? || '%'` (case-insensitive, with
    `%` and `_` escaped), every Factory and Home, newest `last_message_id`
    first.
- HTTP, `src/web/conversations.ts`:
  - `POST /api/conversations/:id/archive` and `POST
    /api/conversations/:id/unarchive`: return the Conversation; 404 when
    missing.
  - `GET /f/:slug/conversations?archived=1` and `GET
    /conversations?archived=1`: the archived feed.
  - `GET /api/conversations/search?q=<text>`: at most 20 results, each `{ id,
    factory, title, archived }`. `q` shorter than 2 characters returns an
    empty list.
- Setting, `src/db/instance-settings.ts`: key
  `settings:conversation-archive-days`, default `ARCHIVE_DAYS_DEFAULT = 7`,
  range 0 to 365. `GET /api/settings` returns it beside `concurrency`; `PUT
  /api/settings/conversation-archive-days` saves it (null returns to the
  default). Follow the concurrency setting's pattern.
- Sweep: in `src/main.ts`, run `archiveIdle()` once at start and then every
  hour (`setInterval`, cleared at shutdown like the existing timers). The
  sweep reads the setting each time; 0 skips the sweep.
- Client: Archive/Unarchive buttons in `ConversationPanel`; the Archived filter
  option in `Threads` and `Home`; a Conversations group in
  `web/app/palette.tsx` that calls the search endpoint when the query has 2 or
  more characters (debounced 150 ms).

## Slice 4: unread

### Behavior

1. A Conversation is **unread** when it has a message from `foreman` or
   `nakara` with an id greater than its `read_message_id`. Its unread count is
   the number of such messages.
2. Opening a Conversation's thread panel, with the browser tab visible, marks
   it read up to its last message. A message that arrives while the panel is
   open and the tab is visible is marked read at once. A message that arrives
   while the tab is hidden is marked read when the tab becomes visible.
3. A new Operator message (any channel) marks everything before it read.
4. An answer that Nakara delivered into a bound Slack or Telegram thread
   counts as read (see Q9).
5. **"New" line:** when the panel opens, it records the `read_message_id` at
   that moment. A divider labeled "New" appears above the first later message
   not written by the Operator. The divider stays until the panel closes or
   shows another Conversation.
6. The feed row shows "<n> new" (behavior 8 of slice 2) and its title in bold
   while the Conversation is unread.
7. **Sidebar:** each Factory row shows the number of its unread Conversations
   that are not archived. The rail's Home link shows the number of unread Home
   Conversations. The existing waiting badge stays (see Q10).
8. Archived Conversations do not count toward any unread count.
9. Work Item threads have no unread state (see Q8).
10. Unread state is one value per Conversation, because a Nakara instance has
    exactly one Operator (CONTEXT.md, **Operator**).

### Technical design

- `ConversationRepository`:
  - `markRead(id, messageId)`: `UPDATE conversations SET read_message_id =
    MIN(last_message_id, MAX(read_message_id, ?))`; notifies only when the
    value changed.
  - `addMessage()`: when the author is `operator`, set `read_message_id` to
    the new message's id.
  - `unreadCounts(ids)` for the feed, and `unreadByFactory()`: `{ factory_id,
    conversations }` for every Factory and Home, archived excluded.
- Bound chats (`src/intake/chat-answers.ts`): after Nakara delivers an answer
  to the bound thread, call `markRead(conversationId, message.id)`.
- HTTP:
  - `POST /api/conversations/:id/read` with body `{ "messageId": number }`.
  - Add `unread: number` to `ConversationSummaryDto` and `readMessageId` to
    `ConversationDetailDto.conversation`.
  - `GET /api/conversations/unread`: `{ factories: { [slug]: number }, home:
    number }`. The client refetches it on the `conversations` change event.
- Client: `ConversationPanel` posts the read mark and draws the "New" line;
  `FactoryRow` and the rail's Home link show the count.

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| How the title is made | (a) A separate title run with the chat model, no tools. (b) The Foreman sets the title with a new MCP tool during its first turn. (c) A direct API call. | (a) | (a) works the same for every harness (claude, codex, pi) and never changes the answer turn's prompt. (b) costs nothing extra but depends on the Foreman remembering to call the tool, and adds instructions to every first turn. (c) needs an API key that Nakara does not require and skips the harness and sandbox. Cost of (a): one short chat-model run per Conversation, billed to the Daily Budget. |
| Where the title run executes | Host, or the same placement as the Conversation Turn. | Same placement | ADR 0003: the sandbox is the trust boundary. The prompt holds Operator and model text, so it gets the same placement even with no tools. |
| Title run in the turns list | Visible as a turn, or hidden. | Hidden (`role = 'title'`) | A visible turn would show "answering" in the thread after the answer arrived. |
| Where unread state lives | A column on `conversations`, or a per-message or per-user table. | Column `read_message_id` | One Operator per instance. A high-water mark is one integer and needs no join. |
| Where N lives | Instance `kv`, factory `factory_settings`, or an environment variable. | Instance `kv` (Q5) | Home Conversations belong to no Factory, so a per-Factory value cannot cover them. |
| Search for ⌘K | Client-side over loaded feeds, or a server endpoint. | Server endpoint | Archived Conversations are not in the loaded feeds; the feeds stop at 100. |

## Assumptions

Each assumption below is a choice made without an answer from the Operator.

- **A1.** The title language follows the Operator's first message (Indonesian
  question → Indonesian title).
- **A2.** The title is at most 60 characters. The stored title keeps the
  existing limit of 120.
- **A3.** "Done" uses `work_items.updated_at` as the close day. A closed Work
  Item is rarely updated after it closes; a later update moves it to a later
  day.
- **A4.** The closed Work Item limit stays 200 (`CLOSED_LIMIT`). Older closed
  Work Items stay reachable from ⌘K by number and from their pages.
- **A5.** The ⌘K search matches titles only. Searching message bodies is part
  of #184 (Foreman remembers).
- **A6.** The auto-archive sweep runs hourly; a Conversation can stay in the
  feed up to one hour past N days.
- **A7.** The four slices ship as four PRs, in the order 1, 2, 3, 4, all with
  `(#183)` in the title. Each is reviewed and merged on its own (as #181 was).

## Open questions

Each question has a proposed answer. The spec above uses the proposed answer.

- **Q1. Feed direction.** Today the feed is chat-style: oldest at the top,
  newest beside the composer, scrolled to the bottom. "Needs you pinned
  first, then active, then done" reads top-down.
  - (a) Top-down: Needs you, Active (newest first), Done; the page opens at
    the top. **Proposed.**
  - (b) Keep chat-style: Done (collapsed) at the top, Active (oldest first),
    Needs you pinned just above the composer.
- **Q2. Does an offer waiting pin a Conversation into Needs you?** Proposed:
  no. An offer does not block anything; the row shows "Offer waiting".
- **Q3. Ordering by last activity.** Proposed: Active orders posts by last
  activity, so a Conversation with a new answer moves up. Today the feed orders
  by when a post began.
- **Q4. Archive Work Items too?** Proposed: no. Done Work Items collapse by
  day, so they no longer push live ones down.
- **Q5. Auto-archive setting.** Proposed: one instance-wide setting, default
  7 days, 0 = never. Alternative: per Factory, with Home on the instance value.
- **Q6. "No offer".** Proposed (literal reading): a Conversation with any
  offer is never auto-archived, also when the offer is old and ignored; the
  Operator archives it by hand. Alternative: only an offer still waiting
  protects it, so an ignored offer older than N days is archived too.
- **Q7. Unarchive on a new message.** Proposed: a new Operator message in an
  archived Conversation unarchives it.
- **Q8. Unread for Work Items?** Proposed: no; Conversations only. Work Item
  threads get many agent messages, and Needs you already marks the ones that
  matter.
- **Q9. Answers read in Slack or Telegram.** Proposed: an answer that Nakara
  delivered into a bound Slack or Telegram thread counts as read in the web
  UI. Alternative: it stays unread until the Operator opens the thread in the
  web UI.
- **Q10. Sidebar display.** The Factory row already has a waiting badge (Inbox
  count). Proposed: keep it, bold the Factory name when it has unread
  Conversations, and add the unread count in a second, muted badge.
- **Q11. Existing Conversations.** The feed in the 2026-12-14 screenshot is
  made of existing Conversations ("halo", "Hi"). Auto-title only acts after a
  first answer, so it does not retitle them. Proposed: the first auto-archive
  sweep archives the idle ones; a one-time backfill gives an auto-title to
  each remaining unarchived Conversation that has an answer, one title run at
  a time, billed to its Factory's Daily Budget. Alternative: no backfill; the
  old ones keep their first-line titles.
- **Q12. Slicing.** Proposed: four PRs in the order auto-title, feed order,
  archive, unread (A7). Alternative: one PR for all four parts.

## Out of scope

- Regenerating a title after later answers. The Operator renames instead.
- Searching message bodies in ⌘K (#184).
- Per-message read receipts, or unread state per device.
- Archiving Work Items (unless Q4 changes).
- Changes to Slack or Telegram messages: the chat bots show no titles, archive
  or unread state.
- New Playwright specs (Epic #171 decision: no Playwright for this epic).
  Visual proof uses screenshots, per the factory's `ui-verification` skill.

## Validation criteria

Run `npm test`, `npm run test:web`, `npm run typecheck` and `npm run check`.
Each must pass. Each criterion below names the test that checks it.

### Migration

- [ ] `src/db/migrate.test.ts`: migration 031 adds the three columns; the
  backfill sets `title_source = 'given'` for a Conversation that began with a
  `nakara` message and `read_message_id = last_message_id` for every row;
  `down` removes the columns and keeps every Conversation.

### Slice 1: auto-title and rename

- [ ] `src/orchestrator/conversation-runner.test.ts`, "titles a Conversation
  after its first answer": with a fake claude that prints the answer and then
  a title, the Conversation's title becomes the cleaned title and
  `title_source` becomes `auto`; the title run uses the `conversation` model
  and effort (argv of the fake claude) and passes no tools.
- [ ] Same file, "does not title twice": a second answer starts no title run.
- [ ] Same file, "keeps the first line when the title run fails": a fake claude
  that exits non-zero for the title run leaves the title and `title_source`
  unchanged and adds no message.
- [ ] Same file, "a rename wins over a late title": `setTitle(id, x,
  'operator')` before the title run ends; the final title is `x`.
- [ ] Same file, "no title for a given title": a Conversation started by
  `post()` starts no title run.
- [ ] Same file, "title run is billed and hidden": the title run's `runs` row
  has `role = 'title'` and counts in `dailySpend()`; `conversationTurns()`
  does not return it.
- [ ] `src/orchestrator/conversation-runner.test.ts` (or a unit test beside
  `cleanTitle`): quotes, Markdown marks, a final period and extra lines are
  removed; 61+ characters are cut to 60 with `…`; an empty result is null.
- [ ] `src/web/conversations.test.ts`, "PATCH renames": 200 with the new title
  and `title_source = 'operator'`; 400 for an empty title or one longer than
  120 characters; 404 for an unknown id.
- [ ] Screenshot: a new Conversation's row and header before and after the
  auto-title arrives, and the header in rename mode.

### Slice 2: feed order and rows

- [ ] `web/features/threads/feed.test.ts` (vitest), `feedSections`:
  - a Work Item with `needsYou.kind = 'question'` is in `needsYou`, not in
    `active`;
  - open Work Items and Conversations are in `active`, newest last activity
    first, grouped by day;
  - complete and cancelled Work Items are in `done`, grouped by `closedAt`
    day, newest day first;
  - the Work Items and Conversations filters apply inside each section.
- [ ] `src/web/conversations.test.ts`, "offer waiting": `offerWaiting` is true
  after an answer with an offer, false after a Work Item is made from the
  Conversation, and true again after a later answer with a new offer.
- [ ] `src/web/items.test.ts`: `closedAt` is set for a complete Work Item and
  null for an open one.
- [ ] `grep -rn "Conversation · read-only" web/` returns nothing.
- [ ] Screenshot: a Factory feed with at least one Needs you Work Item, two
  active posts and two collapsed Done days; a second screenshot with one Done
  day expanded.

### Slice 3: archive

- [ ] `src/web/conversations.test.ts`, "archive and unarchive": after
  archive, the Conversation is absent from `GET /f/:slug/conversations` and
  present in `?archived=1`; after unarchive, the reverse.
- [ ] Same file, "a reply unarchives": an Operator message in an archived
  Conversation clears `archived_at`.
- [ ] `src/db/conversations.test.ts`, `archiveIdle`: archives a Conversation
  idle more than N days with no offer and no Work Item; keeps one with a Work
  Item, one with an offer, one with a queued turn, and one idle less than N
  days.
- [ ] `src/web/settings.test.ts`: `GET /api/settings` returns
  `conversationArchiveDays` with default 7; `PUT` saves 0 to 365; rejects -1
  and 366 with 400; null returns to the default.
- [ ] `src/web/conversations.test.ts`, "search": matches a title
  case-insensitively across a Factory and Home, includes archived results with
  `archived: true`, treats `%` literally, and returns `[]` for a 1-character
  query.
- [ ] Screenshot: the thread panel of an archived Conversation (Archived pill,
  Unarchive button); the Archived filter; ⌘K showing an archived Conversation
  in the Conversations group; the Settings row.

### Slice 4: unread

- [ ] `src/web/conversations.test.ts`, "unread": a Foreman answer makes
  `unread = 1` in the feed and in `GET /api/conversations/unread` for its
  Factory; `POST /read` with the last message id makes both 0; a `messageId`
  above `last_message_id` is capped.
- [ ] Same file, "operator message reads": an Operator message sets
  `read_message_id` to its own id.
- [ ] Same file, "archived do not count": an archived unread Conversation is
  not counted in `GET /api/conversations/unread`.
- [ ] `src/intake/telegram.test.ts` and `src/intake/slack.test.ts`: an answer
  delivered to a bound thread is marked read.
- [ ] Screenshot: a thread panel with the "New" line above the first unread
  answer; the sidebar with an unread count on a Factory row and on the Home
  rail link; a feed row with "1 new".

### Done when (from #183)

- [ ] Screenshot of a Factory feed with seeded data shaped like the
  2026-12-14 screenshot (at least 5 Conversations, 30 done Work Items, 2 Work
  Items needing the Operator): every Conversation row shows a generated or
  renamed title, Needs you is first, and the done Work Items take one row per
  day. The Operator confirms the feed can be scanned by title alone.
