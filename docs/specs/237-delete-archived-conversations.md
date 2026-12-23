# Permanently delete archived Conversations (#237)

> **Status: approved.** The Operator approved the six
> [defaults](#approved-defaults) as proposed.

## Summary

The Operator can archive a Conversation but cannot delete one. This work adds
a permanent delete for one archived Conversation, and one for every archived
Conversation of a feed. Each delete needs a confirmation, because it cannot be
undone. The delete removes the messages, the attachments, the Conversation
Turns, their logs and sessions on disk, and the Slack and Telegram state.
Conversations that are not archived are never deleted. Work Items stay.

Already agreed by the Operator: archived only; a single delete and a delete
all; a confirmation for each; the cleanup includes attachments and all data of
the thread.

## Approved defaults

| # | Question | Default | Alternative |
|---|---|---|---|
| D1 | Work Items made from a deleted Conversation | They stay, with their own file copies and their copy of the transcript. Only the link is cleared. So text from the Conversation survives in those Work Items. | Refuse the delete while such a Work Item exists. |
| D2 | Scope of "Delete all archived" | The archive on screen: one Factory, or Home. It covers every archived Conversation of that scope, also those past the 100 that the list shows. | Every archived Conversation in Nakara. |
| D3 | Daily Budget | Today's recorded spend drops by what the deleted turns cost today. The Factory can then spend that much more today. The confirmation shows the amount. | Keep a spend record that survives the delete. |
| D4 | Backups | No snapshot before a delete. Existing backups are not changed, and the confirmation says so. | Also purge backups, as separate work. |
| D5 | A reply in Slack or Telegram to a deleted Conversation | Nakara answers that the Conversation was deleted. To do this, it keeps a marker on the external message id, with no Conversation id and no content. | Remove the marker too. Slack then ignores the reply without a word, and Telegram sends it to the chat's last Conversation or starts a new one. |
| D6 | Factory delete, which leaves Conversation files on disk today | Follow-up work. This change makes the cleanup reusable for it. | Include it here. |

## Product behavior

### Delete one

1. The panel of an archived Conversation shows a **Delete permanently** button
   beside **Unarchive**. The panel of any other Conversation does not show it.
2. The button opens a confirmation dialog. **Cancel** has the initial focus.
   Escape and **Cancel** close the dialog and delete nothing.
3. **Delete permanently** in the dialog deletes the Conversation. The panel
   closes, the Archived list and its count refresh, and a toast says
   "Conversation deleted".
4. When the server refuses, the dialog stays open and shows the reason.

### Delete all archived

5. The Archived view of a Factory and of Home shows **Delete all archived**
   when the view has at least one Conversation.
6. The dialog shows the real total of the scope. It is not limited to the 100
   Conversations that the list shows.
7. The delete covers only the Conversations that the dialog counted. A
   Conversation archived after the dialog opened stays.
8. The server skips a Conversation that changed after the dialog opened:
   it was unarchived, it got a new message, or it is busy.
9. The toast gives the result: "12 Conversations deleted", or "12
   Conversations deleted, 2 skipped" with the reasons.
10. When nothing in the scope can be deleted, the confirm button is disabled.

### The confirmation

The dialog text is in English, as the rest of the app. It always shows the
first line and the backup line. It shows each other line only when it applies.

- One: "“\<title>” will be deleted with its 14 messages and 2 files, and the
  Foreman's logs and sessions for it. This cannot be undone." All: "38
  archived Conversations of #harbor will be deleted with their 412 messages
  and 9 files, … This includes Conversations that Nakara archived
  automatically. This cannot be undone." Home uses "of Home".
- "3 Work Items made from them stay, with their own copies of the files and
  the transcript."
- "Database backups made before now still hold the messages. Scheduled
  backups are replaced over time. Snapshots made before an upgrade or a
  factory delete stay until you remove them."
- "Today's recorded spend drops by $1.20 (#harbor $0.80, #docs $0.40). The
  Daily Budget then allows that much more today."
- "Messages already in Slack or Telegram stay there."
- "2 Conversations are busy and will be skipped." For a single busy
  Conversation: the refusal text, with the confirm button disabled.

### Busy Conversations

11. A delete is refused while the Conversation has a queued or running run of
    any role (`foreman` or `title`).
12. A delete is also refused while Nakara still works on the Conversation in
    memory: a title run in its setup, or a Work Item being made from it.
13. The refusal text is "A Foreman is still working in this Conversation. Stop
    it or wait, then delete." for a run, and "Nakara is still finishing work
    in this Conversation. Try again in a moment." for work in memory.
14. A turn held by a pause or by the Daily Budget is queued, so it blocks the
    delete. The panel's existing **Stop** cancels it.

### After a delete

15. The Conversation is gone from the feeds, the Archived list, ⌘K, the Runs
    page, the unread counts and the Foreman's memory of new turns.
16. An old link or another open tab shows "This Conversation was deleted or
    does not exist." with no reply box.
17. A Work Item made from it still opens. Its header link to the Conversation
    is gone. Its files and the transcript that its Foreman received stay.
18. The request text of such a Work Item is not edited. Its link leads to the
    text in behavior 16.
19. A reply in the bound Slack thread, or to an old Foreman answer in
    Telegram, gets "This Conversation was deleted in Nakara. Ask again to
    start a new one." No turn starts, and nothing is stored.

## Technical design

### How the area works today

- `archive()`, `unarchive()` and `archiveIdle()` are in
  `src/db/conversations.ts:422-480`. An Operator message unarchives
  (`addMessage`, `:167`).
- The archived lists return at most `FEED_LIMIT` = 100 rows
  (`src/web/conversations.ts:53`). The UI count is the length of that list.
- Foreign keys are on. `conversation_messages.run_id` and
  `.conversation_id`, and `runs.conversation_id`, have no cascade.
  `conversation_files` cascades from both of its parents.
- `work_items.conversation_id` and `work_item_files.file_id` are plain
  integers with no foreign key. So `work_item_files` rows survive a delete of
  the source file row. This was run against the version 36 schema: the row
  stayed and `foreign_key_check` was empty.
- `conversation_files` is the only table in this path without AUTOINCREMENT.
  The same run deleted file 1, and the next upload got id 1 again.

### 1. Migration 037

New file `src/db/migrations/037-conversation-file-ids.ts`, added to
`MIGRATIONS` in `src/db/migrate.ts`. If 037 is taken, use the next number.

```ts
up(db) {
  const used = Math.max(
    highestIn(db, "conversation_files", "id"),
    highestIn(db, "work_item_files", "file_id"),
  );
  rebuild(db, "conversation_files", swap(PLAIN, AUTO));
  seedSequence(db, "conversation_files", used);
  db.exec("CREATE INDEX conversation_messages_run ON conversation_messages(run_id)");
}
```

- `down` drops the index and rebuilds with `swap(AUTO, PLAIN)`.
- The index serves the foreign key check: without it, each deleted run scans
  all of `conversation_messages`.
- A migration cannot see the disk. A factory delete before this change removed
  file rows and left the bytes, so a folder entry can have a higher id than
  any row. In `sweepFreedIds` (`src/orchestrator/freed-ids.ts`), reserve the
  highest `<id>-` prefix in `<workDir>/conversation-files/`. Extend the table
  type of `reserveIds` (`src/db/factories.ts:215`) with `"conversation_files"`.
- Reuse matters beyond the disk: a file is served with `Cache-Control:
  immutable`, so a browser would show the old bytes under a reused id.

### 2. Work in memory: `ConversationHolds`

The run status alone does not make a delete safe. After the first answer is
stored, the turn is finished, and the title run prepares its folders before it
inserts its own run row (`titleAfter` and `title`,
`src/orchestrator/conversation-runner.ts`). A delete in that gap leaves an
orphan folder behind.

```ts
/** Conversations Nakara works on now, whatever their runs say; a delete waits. */
export class ConversationHolds {
  hold(conversationId: number): () => void; // returns the release; counted, idempotent
  held(conversationId: number): boolean;
}
```

- New file `src/orchestrator/conversation-holds.ts`. One instance is on
  `RunControl` (`src/orchestrator/run-support.ts:32`), which all factories
  share. `FactoryRegistry` exposes it as `conversationHolds`, as it does
  `conversationLive`.
- `Scheduler.startTurns` holds from the launch until the turn settles.
- `ConversationRunner.titleAfter` holds synchronously, before its first await,
  and releases when the title run settles.
- `makeConversationWorkItems` (`src/web/conversation-work.ts`) holds from its
  first line and releases in a `finally`. It awaits between Work Items, then
  copies files and writes to the Conversation. Add `conversationHolds` to its
  `Pick<FactoryRegistry, …>` and to `makeOfferedWorkItems`.

### 3. The delete

New file `src/orchestrator/conversation-delete.ts`:

```ts
export type DeleteRefusal =
  | "not_found" | "out_of_scope" | "not_archived" | "changed" | "rearchived" | "busy";

/** What the Operator saw when they confirmed. */
export interface SeenConversation {
  lastMessageId: number;
  archivedAt: string;
  factoryId?: number | null; // the confirmed feed; bulk only
}

export function previewDelete(
  registry, scope: { id: number } | { factoryId: number | null },
): DeletePreview;

/** Rows and kv in one transaction, then the disk. */
export async function deleteConversation(
  registry, id: number, seen: SeenConversation,
): Promise<{ ok: true } | { ok: false; reason: DeleteRefusal; message: string }>;

/** Finish the disk work of deletes that a crash or an error cut short. */
export async function finishDeletes(registry): Promise<number>;
```

The transaction checks and writes in this order. The SQL is in a new
`ConversationRepository.deleteArchived()`. All of it is synchronous, so no
turn can start in the middle.

1. Read the Conversation. Absent: `not_found`. Bulk, and not of the confirmed
   feed: `out_of_scope`. `archived_at` null: `not_archived`.
2. `last_message_id` differs from the `lastMessageId` that the dialog saw:
   `changed`. `archived_at` differs from the `archivedAt` that it saw:
   `rearchived`, because it was brought back and archived again. Nakara never
   gives two archivings the same time.
3. A run with this `conversation_id` in `queued` or `running`, of any role, or
   `holds.held(id)`: `busy`.
4. Read its `conversation_files` rows. Write kv
   `conversation-delete:<id>` = `{"files": ["<file id>-<name>", …],
   "sessions": ["<session id>", …]}`, with the Claude sessions that its runs
   recorded and that no other run or Work Item names. This marker makes the disk work repeatable.
5. Remove the chat state (see section 4).
6. Delete `conversation_files`, then `conversation_messages`, then `runs`, by
   `conversation_id`.
7. Set `work_items.conversation_id = NULL` where it is this id.
8. Delete the `conversations` row.
9. Notify `conversation` (this id), `conversations`, `runs`, `items` and
   `status`.

After the commit, the disk work does this:

- Check the marker first. Its id and names must be exactly what a delete
  writes, and the Conversation and the files must be gone from the database.
  If not, remove nothing and keep the marker.
- Remove each `<workDir>/conversation-files/<name>` in the marker.
- Remove each recorded session from the host's `~/.claude`, where a turn that
  ran without a sandbox (`NAKARA_ALLOW_HOST_FOREMAN=1`) leaves it. Only names
  that are the session's id, or that start with it, are removed. Ask again
  whether another run names the session, and leave it if one does. Follow no
  link at `projects`, in it, or at the folders beside it. A run does not record
  whether it ran on the host; the id of a sandboxed one matches nothing there.
  A turn records its session as soon as the harness reports it.
- Remove each folder in `<workDir>/conversations/` whose name matches
  `^<id>-\d+$`, whole. Read the folder names from disk, not from `runs`: a
  factory that was deleted earlier left a folder but no runs. Never touch
  `factory-<f>`.
- Delete the marker. A missing file is not an error.
- On an error, log `conversation.delete_cleanup_failed` with the marker, and keep
  the marker. The delete still succeeds for the client.

`finishDeletes` runs in `FactoryRegistry.start()` after
`recoverOrphanedRuns`, and in the hourly sweep in `src/main.ts`. It works only
from markers. It does not scan for folders without a Conversation, so a
restored snapshot never causes extra deletions.

Holds are in memory only, so a restart clears them. `recoverOrphanedRuns` has
ended stale `running` rows by then.

### 4. Slack and Telegram

| Key | On delete |
|---|---|
| `slack:conversation:<id>`, `slack:answer:<id>`, `tg:answer:<id>` | Delete |
| `slack:files-scope:<channel>:<ts>` of the bound thread | Delete |
| `slack:made:<message id>`, `tg:made:<message id>` of its messages | Delete |
| The `<id>` entry in `slack:conversations` and `tg:conversations` | Remove the entry |
| `tg:last`, when it names this Conversation | Set to `""`, as `/new` does |
| `slack:talk:<channel>:<ts>` whose value is `<id>` | Set to `deleted` (D5) |
| `tg:m:<message>` whose value has `conversation` = `<id>` | Set to `{"deleted":true}` (D5) |
| `slack:made-item:<item id>`, `slack:seen:*` | Keep: they belong to the Work Item and to Slack's redelivery |

- Put the key names in one module that the intake files and the delete both
  import, for example `src/intake/conversation-keys.ts`.
- `slack.ts` (`:701`) and `telegram.ts` (`:601`) read the D5 marker and send
  the text of behavior 19. Slack first checks that the user is allowed in some
  factory, as it does for a new thread. No file of the reply is stored. When
  the delete comes while the files of a reply download, the bridge removes
  them, but never one that a message has claimed. Removing the rows writes a
  kv marker `file-discard:<file id>` in the same transaction, so the hourly
  sweep of unsent files removes bytes that a crash or an error left.
- `flushConversations` in both files reads the map, awaits the chat API, then
  writes the whole old map back. A delete in between would come back. Replace
  the whole-map write with a helper that reads the map again, and writes the
  one entry only if the Conversation still exists. Use it in `answering()`
  too, which also writes `slack:answer` or `tg:answer` after an await.
- Nakara deletes nothing on Slack or Telegram.

### 5. Copies in the turns of other Conversations

Each turn writes the transcripts of up to 300 other Conversations, archived
ones too, to `<internal>/turn-<run>/conversations.json`
(`conversation-runner.ts:751`). Nothing removes that file today. A deleted
Conversation would stay readable there.

- `ConversationRunner.run` removes its `conversations.json` in a `finally`, on
  every way out. Only that turn's MCP server reads the file.
- `FactoryRegistry.start()` removes every
  `conversations/*/internal/turn-*/conversations.json` left by earlier
  versions or a crash. No turn runs at that point. It looks only in real
  folders with these names, and follows no link.
- A turn of another Conversation that runs during the delete keeps its copy
  until it ends.

### 6. HTTP

All in `conversationRoutes` (`src/web/conversations.ts`). Register the fixed
paths before `/conversations/:id`.

| Route | Result |
|---|---|
| `GET /conversations/delete-preview?id=<id>`, `?factory=<slug>` or `?home=1`; exactly one | 200 `DeletePreviewDto`; 400, 404 |
| `POST /conversations/:id/delete` `{lastMessageId, archivedAt}` | 200 `{deleted: id}`; 404 `not_found`; 409 `policy` with the refusal text |
| `POST /conversations/delete-archived` `{scope: {factory: <slug>} or {home: true}, conversations: [{id, lastMessageId, archivedAt}]}`, 1 to 10,000 | 200 `{deleted: number[], skipped: {id, reason}[]}`; 404 for an unknown factory |

`scope` and `archivedAt` were added in review. Without `scope`, a request could
name an archived Conversation of another feed. Without `archivedAt`, one that
was brought back and archived again passed as the one that the dialog showed.

```ts
interface DeletePreviewDto {
  conversations: {
    id: number; title: string; lastMessageId: number; archivedAt: string;
    busy: boolean; refusal: string | null; // why a busy one cannot go now
  }[]; // archived, no limit
  // The totals below leave the busy ones out: the client does not send them.
  messages: number;
  files: number;
  workItems: number;
  spentToday: { factory: string; usd: number }[]; // runs ended since the UTC day start, only > 0
  chat: boolean; // bound to a Slack thread or a Telegram chat
}
```

- With `?id=`, a Conversation that is not archived gives 409.
- The bulk route calls `deleteConversation` for each entry, in order. Each has
  its own transaction. One failure does not undo or stop the others: an
  unexpected error is logged and reported as skipped with reason `error`.
- `GET /conversations/:id/events`: at the top of the loop, when the
  Conversation no longer exists, send one `conversation_deleted` event and
  return. The delete's `conversation` notification wakes the stream. A
  reconnect gets 404, which ends an EventSource.
- `GET /runs/:id/log` needs no change: a finished run has already ended its
  stream, and a busy one blocks the delete.

### 7. Web

- New `web/features/threads/delete-conversations.tsx`: one Radix dialog for
  both cases, after `web/routes/f.$slug.settings.tsx:689-752`, with
  `danger-solid` for the confirm button. It loads the preview when it opens
  and keeps that answer until it closes: the preview must not refetch while
  the dialog is open.
- `conversation-thread.tsx`: the button beside `ArchiveButton`, only when
  `archivedAt` is set. Add a `trash` icon to `web/ui/icons.tsx`.
- `threads.tsx`: the button in the heading row of the Archived section.
  `home.tsx`: the same row above the archived days.
- On success, remove the `["conversation", id]` queries, invalidate
  `conversations`, `timeline`, `runs`, `status` and ⌘K's
  `conversation-search`, and close the panel if it shows a deleted
  Conversation. The live `conversations` event refreshes the search in the
  other tabs.
- More than 10,000 go in several requests. When one fails, the toast still
  says what the earlier ones deleted, how many got no answer and may be
  deleted, and how many were not tried.
- `ConversationPanel`: when the query error has code `not_found`, show the
  text of behavior 16, even if older data is in the cache. A query keeps its
  last data after a failed refetch, so another tab would otherwise still show
  the thread.

### 8. Docs

- `CONTEXT.md`: under Relationships, add that an archived Conversation can be
  deleted permanently, and that its Work Items stay without the link.
- `README.md`: one paragraph on what a delete removes and what it leaves (the
  list in [Out of scope](#out-of-scope-and-known-limits)).

## Decisions

- **Confirm with a dialog, not inline.** Inline is lighter, and
  `delete-automation.tsx` uses it. The confirmation must carry up to six
  lines, and it is irreversible. The dialog wins.
- **Send ids with the last message id, not only a scope.** A scope alone is
  simpler, but would delete what was archived or answered after the dialog
  opened. Ids alone miss a Conversation that was answered and archived again.
- **A delete marker, not a scan for orphans.** A scan also finds the leftovers
  of factory deletes. But it would delete data after a restore of an older
  snapshot. The marker removes only what the Operator confirmed.
- **Refuse when busy, not stop and delete.** Stopping is asynchronous: the
  process can write until it exits. The Operator already has Stop.
- **Rows first, then disk.** The reverse could lose files of a Conversation
  whose transaction then fails.
- **One transaction per Conversation.** One for the whole bulk would hold the
  database for longer, and one busy Conversation would block all.

## Assumptions

- A1. The app stays in English, although the Operator writes Indonesian.
- A2. No typed confirmation, such as the word "delete", is necessary.
- A3. Everyone who can archive a Conversation in the web app can delete it.
  Slack and Telegram get no delete command.
- A4. A Work Item file whose copy failed when the Work Item was made
  (`work_item.file_copy_failed`) is lost with the Conversation. It is already
  missing from the Work Item today.

## Out of scope and known limits

- **Conversations that are not archived.** Archive first.
- **Automatic delete** after a number of days.
- **Backups (D4).** Only `scheduled` snapshots rotate (`src/backup.ts`).
  `pre-migration-*`, `pre-delete-*` and similar ones are never pruned. The
  upgrade to migration 037 makes one that holds every Conversation. Snapshots
  hold the database only, not the attachment bytes. If a restore brings a
  Conversation back, its files are missing.
- **Factory delete (D6).** It leaves `conversations/` and
  `conversation-files/` data on disk, as today.
- **Quotes in other places.** Another Conversation, a Foreman session or a run
  log can quote the deleted one, for example after `c#<id>`. A Work Item, a
  GitHub issue or a Pull Request can too. They stay.
- **Limits the Operator accepted.**
  - The server deletes a Conversation archived after the preview when a
    hand-made request carries its current `archivedAt` and newest message. The
    UI sends only what its preview listed.
  - An old confirmation matches again if Nakara restarts, the clock steps back,
    and the Conversation is archived anew in exactly the same millisecond.
  - Cleanup follows a link when `conversations` or `conversation-files` itself
    is one.
- **Forensic erasure.** SQLite reuses freed pages later and does not overwrite
  them now. A browser can keep an attachment in its cache.

## Validation criteria

`npm run ci` passes. The tests below exist and pass.

`src/db/migrate.test.ts` (`node --test src/db/migrate.test.ts`)

- [x] V1. Migration 037 keeps every `conversation_files` row, id and index,
  and `foreign_key_check` is empty.
- [x] V2. With file rows up to 3 and a `work_item_files.file_id` of 9, the
  next upload gets id 10. `migrateDown` to 36 works.

`src/orchestrator/freed-ids.test.ts`

- [x] V3. With `conversation-files/20-a.png` on disk and no row, the next
  upload after `start()` gets an id above 20.

`src/orchestrator/conversation-delete.test.ts` (new)

- [x] V4. A Home Conversation with messages, files, turns of two factories and
  a title run is deleted. No row in `conversations`, `conversation_messages`,
  `conversation_files` or `runs` names it. `foreign_key_check` is empty. A
  second Conversation keeps all its rows and files.
- [x] V5. Its file bytes and both `<id>-<factory>` folders are gone.
  `factory-<f>/root` stays, and so does the folder of Conversation 12 when
  Conversation 1 is deleted.
- [x] V6. After the newest Conversation, message, run and file are deleted,
  each next one gets a higher id.
- [x] V7. A Work Item made from it keeps `work_item_files`, the bytes in its
  own folder and the transcript in its `work_received` event. Its
  `conversation_id` is null.
- [x] V8. The delete is refused, and changes nothing, for each of: not
  archived; a new last message; a queued turn; a running turn; a running title
  run; a held Conversation.
- [x] V9. Every row of the table in section 4 holds after a delete, with a
  second bound Conversation unchanged.
- [x] V10. When the disk removal fails, the marker stays, and
  `finishDeletes` completes the work and removes the marker.
- [x] V11. `spentSince` drops by the cost of the deleted turns that ended
  today, and `work_items.cost_usd` does not change (D3).

`src/orchestrator/scheduler.test.ts`, `conversation-runner.test.ts`

- [x] V12. A delete during a turn's setup is refused. After the turn settles,
  the delete succeeds, and a pump starts nothing for that Conversation.
- [x] V13. With `titleSetupHold` open, the delete is refused with `busy`.
  After it settles, the delete succeeds and no folder is left.
- [x] V14. `conversations.json` is gone after a turn that succeeds, fails or
  is refused. A stale one is gone after `start()`.

`src/web/conversations.test.ts`, `conversation-files.test.ts`

- [x] V15. The single route gives 200, 404, and 409 for a Conversation that is
  not archived. Afterwards, the Conversation, its file and its run give 404.
- [x] V16. Bulk: of six previewed Conversations, one is unarchived, one gets
  a reply and is archived again, one is unarchived and archived again, one
  gets a queued turn. The two others are deleted, and four are skipped with
  their reasons. One archived after the preview stays.
- [x] V17. With 120 archived Conversations in a Factory, the preview lists
  120, and the bulk deletes 120. Home and another Factory keep theirs, even
  when the request names them. So does one archived after the preview, when the
  request has a time that is not its own.
- [x] V18. An open `/conversations/:id/events` stream gets
  `conversation_deleted` and closes, with no client disconnect. A reconnect
  gets 404.
- [x] V19. A delete while a Work Item is being made from the Conversation
  gives 409, and the Work Item is complete.
- [x] V20. The item page read model loads for a Work Item whose Conversation
  was deleted, with `fromConversation` null.

`src/intake/slack.test.ts`, `src/intake/telegram.test.ts`

- [x] V21. A reply to a deleted Conversation gets the text of behavior 19, and
  starts no Conversation, turn or file.
  A file it was downloading leaves no row or bytes; when its bytes cannot be
  removed, a later sweep removes them.
- [x] V22. A delete of Conversation B while `flushConversations` awaits the
  chat API for Conversation A does not bring the entry of B back.

`tests/threads-conversations.spec.ts`, `tests/home.spec.ts` (`npm run test:smoke`)

- [x] V23. Delete one from the panel: no button before archiving; Cancel keeps
  it; confirm removes it from the Archived list and from ⌘K, and closes the
  panel.
- [x] V24. Delete all in a Factory and in Home: the dialog shows the total;
  the archive empties; the other scope and the active feed do not change.
- [x] V25. A second tab with the panel open changes to the text of behavior 16
  with no reply box.

Visual proof, made with the computer-use tool:

- [x] V26. An animated recording of V23 and V24, in a Factory and in Home.
- [x] V27. Screenshots of both dialogs at desktop and mobile width, in the
  light and the dark theme, with every optional line shown. The single dialog
  for a busy Conversation too, with its reason, the backup line and the
  disabled button.
