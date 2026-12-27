# Branching Linked Work Items (#46)

> **Status: approved by the Operator (2026-12-27).** Part 1 is implemented in [PR #273](https://github.com/alwisofwan1/nakara/pull/273). Parts 2 and 3 are not built. See [Decisions](#decisions).

## Summary

Today a Work Item waits for at most one other, and an offer is a chain. This spec lets a Work Item wait for several others, so that one offer can describe a branching graph. Parts that do not depend on each other start together, inside the existing concurrency limit and Daily Budget. A part starts only when everything it waits for has merged.

The work is split into three parts. **This Work Item delivers part 1 only.** Part 2 (merge conflicts and stale bases) is recorded here as settled design. Part 3 (graph view) is recorded as scope.

## What exists today

| Area | Today | In part 1 |
|---|---|---|
| Link data | `work_items.waits_for`, one nullable id (`src/db/migrations/029-linked-work-items.ts`) | Replaced by a table with one row per link |
| Link rules | `createItem`, `link`, `links`, `heldItems`, `linksDue` (`src/db/items.ts:176-320`) | Changed to several links |
| Delivery | `deliverLinks` runs on each pump (`src/orchestrator/links.ts`) | Releases an item only when all its links have merged |
| Gate | `linkHolds`, `mentionRefused` (`src/domain/policy.ts:768-798`), fed by `linkState` (`src/orchestrator/pull-request-gate.ts:147`) | Reads a list |
| Offer | A chain of at most 4: `waiting`, max 3 (`src/mcp/conversationMcp.ts:306`); `made.at(-1)` makes the chain (`src/web/conversation-work.ts:150`) | A graph of at most 8 |
| Concurrency | One limit for agent runs across all factories, default 2, Operator range 1 to 10 (`src/db/instance-settings.ts`). Queued runs start by run id, oldest first (`src/db/runs.ts:413`, `src/orchestrator/scheduler.ts`). Foreman Turns have their own limit of 2 | Reused, unchanged |
| Daily Budget | Per factory. `Factory.canStart` is read before each start (`src/orchestrator/factory.ts:534`). A run counts when it ends (`src/orchestrator/daily-budget.ts`) | Reused, unchanged |
| Best-of-N | N attempts of one implement inside one Work Item. Each attempt is an ordinary queued run (`src/orchestrator/attempts.ts`) | Unchanged. It picks the best result; it does not divide work |
| Conflicts | Nakara does not read whether a PR conflicts or is behind. The Operator sees GitHub's error after pressing merge (`src/orchestrator/operator-merge.ts`) | Unchanged until part 2 |

One defect in today's code matters here: when a factory is deleted, a link to one of its closed, unmerged items points at nothing, and `linkState` then lets the waiting item start. Part 1 closes this gap.

## Product behavior (part 1)

### Offer and creation

1. The Foreman can offer 2 to 8 Work Items in one offer. Each entry after the first names the earlier entries it waits for, or names none.
2. An entry with no dependency starts at once. Several such entries start together.
3. An entry may be in another factory, and may wait for entries in other factories.
4. The offer is refused when an entry names itself, a later entry, an entry that does not exist, or the same entry twice. The whole offer is refused, and nothing is created.
5. The draft card numbers every entry and says "Starts at once" or names what it waits for. The Operator creates all of them with one press, or discards the draft.
6. An old offer without dependency data keeps its meaning: each entry waits for the one before it.

### Start

7. An item starts no Run while any item it waits for has not merged. This includes a dependency that is stuck, paused, failed or over its Budget: it is still open, so the wait continues.
8. When the last dependency merges, the item starts, and its Foreman is told once. A partial merge starts no Foreman Turn; it is visible on the item page.

### Failure

9. When a dependency closes without merging, the waiting item asks the Operator, once for that dependency. It asks at once, even when other dependencies are still open. It still starts no agent run.
10. An item with one merged and one closed dependency does not start.
11. Indirect dependents stay held. If A fails, B (waits for A) stays open, so C (waits for B) stays held. If the Operator cancels B, rule 9 applies to C.
12. Siblings that do not depend on the failed item go on.
13. A PR that is closed unmerged while its Work Item is still open keeps dependents waiting. Rule 9 applies only when that Work Item closes.
14. A dependency that completes without a PR counts as closed without merging, as today. The Operator then chooses "Go on without it".
15. "Go on without it" removes one named dependency. The item still waits for the others. It starts when nothing is left to wait for.
16. A restart, or a repeated merge or close event, neither starts an item twice nor asks twice.

### Limits

17. Parallel parts use the same queue as all other work. There is no separate allowance for them.
18. When more runs are ready than there are slots, the oldest queued run starts first. An item whose run waits for a slot shows **Queued**, not **Working**.
19. When a factory reaches its Daily Budget, its parts start no new Run until 00:00 UTC or until the Operator raises the cap. The Inbox shows this, as today. Parts in other factories go on.
20. **The day can end above the cap.** Runs in progress finish, and their cost counts only when they end. The excess is at most the full cost of the run that reached the cap and of the runs in progress at that moment. More slots in use make a larger excess possible. This is today's rule, and the Operator chose to keep it.
21. Each part has its own Budget and run limit, copied at creation. Eight parts can together spend up to eight Budgets. Parallel work shortens waiting; it is not automatically cheaper.

## Technical design (part 1)

### Data: migration 045

Use the next free number if 045 is taken.

```sql
CREATE TABLE work_item_links (
  item_id INTEGER NOT NULL REFERENCES work_items(id),
  waits_for_id INTEGER NOT NULL,   -- no REFERENCES: the row outlives a deleted item
  closed_told_at TEXT,             -- dependency_closed was recorded
  released_at TEXT,                -- the item may start; set on all its rows together
  PRIMARY KEY (item_id, waits_for_id),
  CHECK (item_id <> waits_for_id)
) WITHOUT ROWID;
CREATE INDEX work_item_links_waits_for ON work_item_links(waits_for_id);
ALTER TABLE work_items ADD COLUMN link_group INTEGER;
```

- `up` copies each non-null `waits_for` into one row, then drops the old index and column.
  - `released_at` is the time of the `dependency_merged` event whose payload `waitsFor` is that id; null without one.
  - `closed_told_at` is the same for `dependency_closed`.
  - A row where `waits_for` equals the item's own id (see `down`) becomes `waits_for_id = 0`.
- `link_group` is the id of the first Work Item of the offer. All items of an offer with 2 or more entries carry it, also those without links. Other items have null.
  - Part 2 needs it to know which parts came from one offer. `conversation_id` is not enough, because one Conversation can make several offers.
  - Part 2 reads the repository and base branch from the PR, so part 1 records neither.

`down` recreates the column and index of migration 029 and drops the table and `link_group`. The old format holds one link, and the old code lets an item start when its link points at nothing. `down` therefore sets `waits_for` as follows:

| Item | `waits_for` after rollback |
|---|---|
| Released, one row, and a `dependency_merged` event names that id | That id |
| Released, any other case | null |
| Not released, every dependency merged | Any one of them; the old code then releases it |
| Not released, exactly one dependency not merged, and that item exists | That id |
| Not released, two or more not merged, or one that no longer exists | **The item's own id** |

An item that waits for itself never starts in the old release, so a rollback cannot start it by mistake. The Operator can cancel it there. After a new upgrade, `waits_for_id = 0` counts as a closed dependency, and the Operator is asked whether to go on. The original links are not restored; the pre-downgrade snapshot holds them.

### Links: `src/db/items.ts`

"Merged", for a link, means `released_at IS NOT NULL OR other.pr_merged = 1`. "Closed" means not merged, and the other item is complete, cancelled or missing.

- `createItem({ waitsFor?: number[], linkGroup?: number | null })` inserts the item and its link rows in one transaction. It refuses a missing id or a duplicate with `LinkRefused`. An item with links starts as `waiting_human`, as today.
- `link(id, waitsFor: number[])` replaces the links of an item that is not released. It refuses itself, a missing item, a duplicate and a cycle. The cycle check follows **every** link from each new dependency with a visited set. Creation cannot make a cycle, because a new item has no dependents.
- `links(id)` returns `{ waitsFor: LinkedItem[]; waitedBy: LinkedItem[] }`, ordered by id. `LinkedItem.factory` becomes `string | null`; null means the item no longer exists, with `stage: "cancelled"` and `merged: false`.
- `heldItems()` returns two sets:
  - `runs`: open items with any unreleased link. Their queued agent runs do not start.
  - `turns`: the items in `runs` that have no closed dependency. Their Foreman Turns do not start either. An item with a closed dependency may take a turn, to ask the Operator.
- `goOnWithout(id, otherId)` deletes one unreleased link. When every remaining link has merged, or none remains, it sets `released_at` on the rest and returns `released: true`.
- Remove `WorkItem.waits_for`. Update its readers: `linkOf` (`src/web/items.ts:545`) and the Conversation snapshot (`src/orchestrator/conversation-runner.ts:461`), where `waitsFor` becomes `number[]` with the unmerged ids (`src/mcp/types.ts:83`).

`deleteFactory` (`src/db/factories.ts:140`) deletes the link rows whose `item_id` belongs to the factory, before it deletes the items. It keeps rows of other factories' items that point at the deleted ones. Those now count as closed, so the waiting item asks instead of starting.

### Delivery: `src/orchestrator/links.ts`

On each pump, before the scheduler reads `heldItems()`, for open items with unreleased links:

1. For each closed dependency with `closed_told_at` null: set it, and record `dependency_closed` with `{ waitsFor, label }`, in one transaction.
2. When every dependency has merged: set `released_at` on all rows, set the item `active`, and record **one** `dependency_merged`, in one transaction.

```ts
// dependency_merged; waitsFor is the highest id, for the rollback table above.
{ waitsFor: number, label: "ledger #7, web #9", merged: { id: number, label: string, prUrl?: string }[] }
```

- The timestamps replace the search through old events as the "told once" guard. A commit is atomic, so a crash either repeats the whole step or none of it.
- Release is final. If a dependency later records another PR, which sets its `pr_merged` back to 0, a released item is not held again. An item that is not yet released is.
- `prompts.ts:536` lists every entry in `merged`. An event without `merged`, from before the upgrade, reads `label` and `prUrl` as today.
- Label a missing item `deleted Work Item #<id>`, or `a Work Item lost in a rollback` for id 0.

### Policy: `src/domain/policy.ts`

`PolicyState.waitsFor` becomes `{ label; merged; closed }[]`. `linkHolds` and `mentionRefused` use the entries that are not merged:

- None: the item may start.
- At least one closed: refuse, name each closed one, and tell the Foreman to `ask_human` whether to go on without it or to cancel. Also name those still open.
- Otherwise: refuse, name all that are open, and tell the Foreman to end its turn.

Policy stays the second barrier behind the scheduler for `dispatch_agent`, `follow_up` and mentions.

### Offer: new `src/domain/offer-links.ts`

```ts
export const MAX_OFFERED = 8;
/** 1-based positions; 1 is the offer's first entry. Absent: the entry before. */
export type OfferLinks = { waitsFor?: number[] };
export function offerWaits(
  rest: readonly OfferLinks[], // entry 2 and later
): { ok: true; waits: number[][] } | { ok: false; reason: string };
```

- An entry may name only earlier positions. Every valid offer is therefore free of cycles, and creation in list order always finds the dependencies.
- `[]` means "starts at once". A value that is not an integer from 1 to the entry's position minus 1, or that occurs twice, makes the offer invalid. Do not clamp or drop such values.
- The reason names the entry and the bad value, so the Foreman can correct its call.
- Use this one function in all four places: the `offer_work_item` tool, `readOffer` (`conversation-runner.ts:1315`), the draft body of the API (`src/web/conversations.ts:180`; invalid input returns 400, as its other fields do), and `makeWorkItems`.
- Add `waitsFor` to the `waiting` entries, to `WorkItemOffer`, to `WorkDraft`, to `WorkItemDraft` (`web/lib/api.ts:544`), and to the mappers in `conversation-thread.tsx:609` and `src/intake/chat-answers.ts:218`. The first entry has no such field. Raise both list limits from 3 to `MAX_OFFERED - 1`.
- Web code cannot import values from `src/domain`. The draft card gets its own small pure function for the default (see UI); the server still checks every offer.
- An older release ignores `waitsFor` and reads a chain. A chain waits at least as long as the graph, so this is safe.

`makeWorkItems` replaces `made.at(-1)` with the ids at the offered positions, and passes `link_group`. It sets the group on the first item before it creates the second. All factories, repositories and links are checked before the first item is created, as today. If a creation fails midway, the items already made stay, as today; each has all its links, so none can start early.

The line in the Conversation keeps today's text for a pair. In general: `Created #1 A, and #2 B, which waits for it, and #3 C, which starts at once, and #4 D, which waits for #2 and #3`. Use "it" only when entry 2 waits for entry 1.

### API: `src/web/api.ts:1591`

Replace `DELETE /items/:id/waits-for` with `DELETE /items/:id/waits-for/:other`. Accept only all-digit ids in range (0 included for `:other`).

- 404: the item does not exist. 409: it is closed, or has no unreleased link to `:other`.
- In one transaction: call `goOnWithout`; set `active` when released; record a `human_message` that names the dropped dependency and those it still waits for.
- When no closed dependency remains, answer every pending question that the closed dependencies caused with "Go on without <label>, <label>", naming each one dropped since that question was asked. Two that close at different times give two questions. Otherwise the item keeps asking a question that is already settled. A question about something else stays pending: its turn handled no link Event, and it names none of the dependencies that closed.
- When only open dependencies remain, the message stays pending and starts no Run. The Foreman reads it at its first turn after release. When another closed dependency remains, the Foreman may take a turn, but Policy still refuses agent runs.

### UI (simple text; the graph view is part 3)

Put each show/hide rule and label in pure functions: `web/features/item/links.ts` and `web/features/threads/offer-links.ts`.

- **Draft card** (`conversation-thread.tsx:989-1070`): the first entry shows "1 · Starts at once". The list shows for each other entry its number, title, factory, repository, and "Starts at once" or "Waits for 1. <title>, 3. <title>". The text below says that parts that start at once share the run slots and the Daily Budget. The list is read-only; only the first entry's fields can be edited, as today.
- **Item page** (`item-links.tsx`, `item-view.tsx:191`): one row per dependency, with "merged", "not merged yet" or "closed without merging". Each closed row has its own **Go on without it** button. A missing item shows its label without a link.
- **Thread list and status** (`threads.tsx:613`, `item-detail.ts:457`): "Waits for ledger #7" for one, "Waits for ledger #7 and 2 more" for several. Count only those not merged.
- **Inbox** (`src/web/inbox.ts:286`): name each closed dependency.
- **Queued**: add `agent.queued` to `ItemViewDto`. `statusOf` returns "Queued" for it, and the list's live dot does not pulse.
- `ItemViewDto.waitsFor` becomes an array of the links that are not merged. `needsYou` is `failed` with `LINK_CLOSED` when any of them is closed.

### Words agents and people read

- `offer_work_item` description, and both places in `conversation-runner.ts` that describe linked offers (the `/work` prompt and `conversationSystemPrompt`): explain `waitsFor`. Tell the Foreman to leave a dependency out only when neither part needs the other's result and they do not change the same files. Tell it to say this in its answer.
- `factory/agents/foreman/agent.md` and `factory/agents/spec/agent.md:53`: the user can still create the parts one by one, or ask the Foreman in a Conversation to offer the remaining parts as one linked offer. A Work Item still cannot create others.
- `CONTEXT.md` ("Linked Work Item" and its two relationships) and ADR 0007 rule 9: several dependencies, and release when all have merged.

## Part 2: merge conflicts and stale bases (settled design, not built here)

"Parts" are Work Items with the same `link_group`.

### Conflict

1. Nakara reads GitHub's `mergeable` for a part's open PR during its poll, at handoff and at the merge click. `UNKNOWN` is not a conflict; read it again at the next poll.
2. On a conflict, an event wakes the part's Foreman, once per pair of PR head and base commit. It sends a follow-up to the **part's own implementation agent**, in its session. The agent merges the latest base into its branch, resolves the conflict, tests and pushes. It does not rebase or force-push.
3. Cap: **2 such follow-ups per Work Item**, counted apart from the revision limit. The Budget, run limit, concurrency and Daily Budget still apply.
4. Nakara asks the Operator when 2 follow-ups are used, or when the agent reports that the two changes contradict each other. The agent must not drop a sibling's behavior to make the merge pass.
5. A dependent that has not started needs no fix: its clone is made after its dependencies merged.

### Clean merge that breaks together

6. The rule covers parts of the same offer, in the same repository, with the same base branch.
7. The merge is refused until the PR contains the latest base commit **and** its checks pass on that head. Read this by comparing base and head commits. GitHub's `BEHIND` state is not enough: `main` does not require an up-to-date branch today.
8. When a sibling merges, Nakara updates the remaining open PRs through GitHub's update-branch call, with the expected head commit. No agent runs for a clean update, and it does not use the cap in rule 3. Each sibling merge costs one more CI run for each remaining PR.
9. If checks then fail, the normal CI-failure follow-up applies, with the revision limit. When that limit is used up, Nakara asks the Operator.
10. The Operator still confirms every merge.

### Possible endless "Waiting for CI" (not reproduced)

GitHub does not start `pull_request` workflows for a PR that conflicts. `checksNotReported` (`src/domain/checks.ts`) reports such a head as pending when the repository has workflows. From the code, handoff then waits for checks that never come. **Nobody has reproduced this.** Part 2 first reproduces it, then reads the conflict before it waits for CI. This wording fix applies to every Work Item; the automatic follow-up applies to parts only.

### What stays manual until part 2 merges

- The Operator notices a conflict, from GitHub's error at the merge click or on the PR page. An item can also stay at "Waiting for CI"; check its PR for a conflict.
- The Operator asks for the fix: a message on the Work Item, "merge the latest base and resolve the conflicts". After a review this uses the revision limit. When that limit is used up, comment on the PR instead. Start the comment with `/nakara` when agents use the same GitHub login as the Operator.
- The Operator decides whether a green PR is still safe after a sibling merged. Nakara does not warn. To be safe, press **Update branch** on GitHub and wait for CI before the next merge.
- The best protection is a good split: parts that run together do not change the same files.

## Parts and dependencies

| Part | Scope | Waits for, and why | Can run at the same time as |
|---|---|---|---|
| **1 (this Work Item)** | Several dependencies, branching offers, failure safety, limits, text lists in the UI | Nothing | None |
| 2 | Conflicts and stale bases, as designed above | Part 1: it needs `link_group`, and both change `policy.ts` and `pull-request-gate.ts` | Part 3 |
| 3 | Graph view on the draft card, item page and thread list, phone and desktop | Part 1: it needs the links. [PR #271](https://github.com/alwisofwan1/nakara/pull/271): it changes the same UI files | Part 2, which must leave those UI files alone apart from the merge card (`ask-card.tsx`) |

Part 3 shows the parts of one offer in layers from left to right on desktop and from top to bottom on phone. Each part shows its state and what it waits for. The view opens from the item page and from the Conversation, marks the current item, and keeps a text list for screen readers. Editing links after creation is not part of it.

### Text to create part 2

**Title:** Linked Work Items: tangani konflik merge dan base yang sudah bergeser

> Kerjakan bagian 2 dari `docs/specs/46-branching-linked-work-items.md`; desain dan keputusannya sudah disetujui di sana. Bila PR sebuah bagian konflik, Nakara mendeteksinya dan mengirim agen implementasi bagian itu untuk memperbarui branch, paling banyak 2 kali per Work Item, terpisah dari batas revisi. Setelah itu, atau bila kedua perubahan saling bertentangan, tanyakan ke Operator. Untuk bagian dari tawaran yang sama, di repository dan base branch yang sama, tolak merge sampai PR memuat base terbaru dan CI-nya lulus lagi. Reproduksi dulu dugaan "Waiting for CI" tanpa akhir pada PR yang konflik, lalu perbaiki. Mulai setelah bagian 1 di-merge.

### Text to create part 3

**Title:** Linked Work Items: tampilan graf di HP dan desktop

> Kerjakan bagian 3 dari `docs/specs/46-branching-linked-work-items.md`. Tampilkan ketergantungan antar Work Item sebagai graf yang jelas di kartu tawaran, halaman item, dan daftar thread, di HP dan desktop: mana yang jalan bersamaan, mana yang menunggu dan menunggu apa, dan mana yang gagal. Sediakan juga daftar teks untuk pembaca layar. Mengubah ketergantungan setelah item dibuat tidak termasuk. Mulai setelah bagian 1 dan PR #271 di-merge; boleh jalan bersamaan dengan bagian 2.

## Decisions

Chosen by the Operator (2026-12-27):

| Question | Chosen | Not chosen, and why |
|---|---|---|
| Split | Three parts | One PR: conflict handling would arrive with branching, but the PR repeats the size problem of #43 |
| Who fixes a conflict | The part's own agent, at most 2 times, own counter | The revision limit as counter: a conflict could use the revisions a review needs. Always ask: the most waiting |
| Clean merges that break together | Refuse until up to date and green, for parts of one offer | Every Work Item: slows unrelated work. A warning only: a broken `main` stays possible |
| Daily Budget | Keep the rule; state the excess | Reserve estimated cost: estimates are unreliable, and it changes the rule for all work |
| Offer size | At most 8 | 4: too small for a real split. 12: hard to read on a phone |

Shown to the Operator, who did not object: the start rule, asking on failure, "Go on without it" for one named dependency, the Operator confirming each merge, and the default of 2 agent runs across all factories.

Made in this spec. **The first three were not shown to the Operator before:**

- **Queue order stays oldest first**, for all work together. A priority for parts would delay unrelated work, and equal shares per offer would add a scheduler. Cost: a large offer can occupy the queue ahead of later work.
- **Best-of-N stays unchanged.** Each attempt takes a slot. A part with 3 attempts can delay its siblings.
- **Old links and offers keep working, and a rollback never starts a waiting item by mistake.** Cost: an item with several open dependencies stays stopped after a rollback, and its original links are lost. Refusing the rollback was rejected: it would block an emergency.
- **A link table, not a JSON list on the item.** The reverse question ("what waits for this?") and the two timestamps need rows. The old column is dropped, so there is one source of truth.
- **One Foreman Turn at release, not one per merge.** A turn that cannot dispatch only costs money.
- **Dependents wait for the merge; they do not build on an unmerged branch.** Stacked branches would start sooner, but a rejected part would then invalidate its dependents.

## Assumptions

- The Operator cannot edit dependencies in the draft. To change them, discard the draft and ask the Foreman for a new offer.
- An offer cannot make an entry wait for a Work Item that already exists.
- In part 2, an update of the branch does not start a new review. The handoff summary says that the update was not reviewed.
- Part 1 and PR #271 both edit `conversation-thread.tsx`, `threads.tsx` and `item-view.tsx`. Part 1 does not wait. Whichever merges second resolves the overlap.

## Out of scope

- Several writers on one Work Item (a swarm). Postponed until stages 1 and 2 have proved themselves.
- Best-of-N as a way to go faster.
- A shared Budget for a whole offer, automatic merging, and automatic retry of a failed part.
- A Work Item that creates or links other Work Items by itself.
- A change to the Foreman Turn limit or the concurrency default.

## Validation criteria (part 1)

There are 14, slightly above the guide of about 12. The migration, the safety rules and the offer cannot be used apart. Run only the named files locally; CI runs the full suite in "Unit tests and lint" and "E2E tests". The names are for new tests, unless marked as existing.

1. **Migration.** `node --test src/db/migrate.test.ts`, "migration 045 …": `up` copies waiting, released and told links; `down` gives each row of the rollback table; no waiting item is released by it; the schema equals version 44; a second `up` turns a self-link into id 0.
2. **Rollback is safe in the old code.** Same file: after `down`, the old hold query (copied into the test as SQL) still holds an item with two open dependencies.
3. **Several links.** `node --test src/db/links.test.ts`: an item waits for several items in two factories; a missing id, a duplicate, itself, and a cycle through a **second** link are refused; a refused creation leaves neither item nor link.
4. **Release.** `node --test src/orchestrator/scheduler.test.ts`: in a diamond, both middle parts start in the same pump after the first merges. The last starts nothing after one merge, and starts once after both. A second pump, and a new Scheduler on the same database, record no second event.
5. **Failure.** Same file: with one dependency merged and one cancelled, no agent run starts, also not one already queued, and `dependency_closed` is recorded once over two pumps. With one cancelled and one open, the Foreman wakes at once. A sibling goes on. An indirect dependent stays held. A dependency that is paused or over its Budget keeps its dependents held.
6. **Policy.** `node --test src/domain/policy.test.ts`: dispatch, follow-up and mention are refused for open + merged, and for closed + merged; they are allowed when all have merged. The refusal names each dependency that holds.
7. **Go on without one.** `node --test src/web/conversations.test.ts`: with two closed dependencies and one open, each call removes only the one named, and the item stays held until the last is gone. Every pending question they caused is answered when no closed one remains; one about something else stays pending. A repeated call returns 409. `:other` as `7x`, `-1`, `1.5` or an oversized number is refused, and changes nothing.
8. **Deleted factory.** `node --test src/db/links.test.ts`: when a closed, unmerged dependency is deleted with its factory, the waiting item stays held and is due to ask once.
9. **Offer rules.** `node --test src/domain/offer-links.test.ts src/mcp/conversationMcp.test.ts`: absent, `[]`, itself, a later entry, 0, a fraction, a string, a duplicate, 8 entries (accepted) and 9 (refused).
10. **Creation.** `node --test src/web/conversations.test.ts src/intake/chat-answers.test.ts`: a four-item diamond across two factories gets the right links and one `link_group`, from the web and from a chat button. Two offers of one Conversation get different groups. An invalid offer creates nothing (400). An old offer still makes a chain (existing test).
11. **Concurrency.** `node --test src/orchestrator/scheduler.test.ts`: with 2 slots and 5 ready parts, at most 2 agent runs are ever active, and they start in run-id order.
12. **Daily Budget.** `node --test src/orchestrator/registry.test.ts`: 3 ready parts and 1 slot; the first run ends at the cap; no further agent run or Foreman Turn of that factory starts, while a part in another factory does. After the cap is raised, the rest start. A second case has two runs in progress when the cap is reached: both finish, the day ends above the cap, and nothing new starts.
13. **UI rules.** `npx vitest run web/features/item/links.test.ts web/features/threads/offer-links.test.ts` and `node --test src/web/items.test.ts src/web/item-detail.test.ts`: labels for none, one and several; the button shown for closed and hidden for open and merged; "Queued" against "Working"; the default dependency of an old offer.
14. **UI in the browser.** `npm run build && npx playwright test tests/linked-work-items.spec.ts --project=root`, at 1440 and 390 px: create a graph of 8 with titles of 200 characters, one of them without spaces; open the item with several dependencies; cancel one dependency; press **Go on without it**; reload and see that only this one is gone. There is no horizontal scroll at any step. Screenshot the draft card, the item page with merged, open and closed dependencies, and the thread list, per the `ui-verification` skill. Add the fixtures to `tests/server.ts`. The existing pair test stays, with its new words.

Before the PR leaves draft, also run `npm run typecheck` and `npm run check`. Search `src/`, `factory/`, `CONTEXT.md`, `docs/adr/` and `README.md` for "the one before", "waits for at most one" and "waits for another", correct each outdated rule, and list the files checked in the PR description.
