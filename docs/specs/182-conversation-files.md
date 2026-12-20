# Images and files in Conversations (#182)

> **Status: APPROVED by the Operator (2026-12-20).** The proposed answer to
> each [open question](#open-questions) (Q1–Q8) stands as the decision:
> images and text files only, a note for harnesses that cannot see images,
> every file of the Conversation carried to its Work Item.

## Summary

The fastest bug report is a screenshot; the fastest brief is a pasted log.
Today every Conversation path is text-only: the web composers send
`{ message }`, Slack and Telegram reply "I can't read images or files yet"
(`FILES_UNREAD`, #179), and the Foreman is only told that something came.

This work lets the Operator attach images and text files to a Conversation
message, from the web (paste, drop, or an Attach button), Slack and Telegram.
Nakara stores each file with its Message, hands it to the Foreman's turn as a
read-only file it can open, and carries the files over to a Work Item made
from the Conversation.

Three slices, three PRs:

1. **Web attachments and the Foreman reads them**: storage, upload, the
   composer, the thread, the turn.
2. **Slack and Telegram files**: the bridges download what the Operator
   sends instead of saying they cannot read it.
3. **Carry over to a Work Item**: the files go with the Work Item, staged
   read-only for its agents.

Part of Epic #185 (the Foreman as a chat bot). ADR 0007 stays in force: a
Conversation is read-only, and an attachment changes nothing in any repository.
ADR 0003 stays in force: the files reach the turn only as a read-only mount in
its sandbox.

## How the area works today

- **Messages.** `conversation_messages` (migration 027): `body` text and a
  `meta` JSON. The web routes validate `{ message: string }` (1 to 20 000
  characters, `src/web/conversations.ts` `messageBody`). There is no upload
  or multipart endpoint anywhere in `src/web`, and no request body limit
  beyond zod's.
- **Turn.** `conversationPrompt` puts each message's `body` in the prompt.
  The container mounts the turn folder read-write and the checkouts, the
  definition and the MCP code read-only; the cwd is the factory's shared
  checkout root. The Foreman has `Read`, `Grep`, `Glob`, the Nakara MCP tools
  and read-only `gh`.
- **Harnesses.** `claude`, `codex`, `pi`, `qwen`; all get the prompt on
  stdin; none gets an image today. claude's `Read` opens images; codex has
  `view_image` (the reviewer already opens staged screenshots with it,
  `src/orchestrator/prompts.ts`).
- **Chats.** Slack has no `files:read` scope and downloads nothing; Telegram
  never calls `getFile`. Both say `FILES_UNREAD` and wrap the text with
  `withUnreadFiles` (`src/intake/chat-answers.ts`).
- **Work Item from a Conversation.** `makeConversationWorkItems` passes the
  transcript text to the Foreman; nothing is copied to disk.
- **Evidence** (migration 010, `src/runner/evidence.ts`) is the pattern to
  reuse: an extension allow-list, a 10 MB cap, realpath checks, files kept
  under the item's internal folder, staged read-only into the workspace for
  an agent.

## Data model (migration 032)

```sql
CREATE TABLE conversation_files (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES conversation_messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,          -- the name it came with, cleaned
  kind TEXT NOT NULL CHECK (kind IN ('image', 'text')),
  mime TEXT NOT NULL,          -- from the allow-list, never from the client
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('web', 'slack', 'telegram')),
  created_at TEXT NOT NULL
);
CREATE INDEX conversation_files_message ON conversation_files(message_id);
```

- A file uploaded from the web but not yet sent has `conversation_id` and
  `message_id` NULL (pending, Q8). A sweep deletes pending files older than
  24 hours, rows and bytes.
- The bytes live at `<workDir>/conversation-files/<id>-<name>`, one folder
  for every file, outside every workspace, owned by Nakara. A turn gets its
  Conversation's files hard-linked (a copy across filesystems) into
  `<conversation internal>/files/`, and only that folder is mounted,
  read-only.

## Limits (Q1, Q2)

| | Value |
| --- | --- |
| Images | `.png .jpg .jpeg .webp .gif`, checked by magic bytes, not by name. No SVG (it is script). |
| Text files | `.txt .log .md .json .yaml .yml .toml .csv .tsv .xml .html .diff .patch .sql .env.example` and source files (`.ts .tsx .js .jsx .py .go .rs .rb .java .kt .swift .c .h .cpp .cs .php .sh`), and a file of any name that is valid UTF-8 with no NUL byte. |
| Per file | 10 MB (as evidence). |
| Per message | 10 files. |
| Request body | 25 MB for the upload route, `hono/body-limit`; every other route 1 MB. |

Anything else is refused with a message that names the file and the reason
("design.pdf: PDFs are not supported yet"). Cost needs no new limit: a turn
that reads an image costs what it costs and counts in the Daily Budget like
any turn.

## Slice 1: web attachments and the Foreman reads them

### Behavior

1. Every Conversation composer (Threads "Ask the Foreman", the thread
   reply, Home) takes files three ways: **paste** an image or file, **drop**
   onto the composer, or the **Attach** (paperclip) button. New work mode
   (a Work Item composer) is unchanged.
2. Each file shows as a chip above the text while it uploads: a thumbnail for
   an image, an icon, name and size for a text file, with a remove (×)
   button. A refused file shows its reason in the chip, in `bad`, and is not
   sent.
3. Send is enabled when there is text or at least one uploaded file (Q4). A
   message with files and no text starts its Conversation titled
   "<first file's name>".
4. In the thread, a message's files show under its text: images as
   thumbnails (at most 240 px tall, click opens the full image in a new tab),
   text files as chips (name, size; click opens it as plain text).
5. The Foreman's turn gets each file of the Conversation's messages it reads,
   as a read-only file, and the prompt names them under their message:
   `Attached: /…/12-screenshot.png (image/png, 240 KB)`.
6. Harnesses that open images (claude with `Read`, codex with `view_image`)
   are told to open them. pi and qwen are told an image came that they cannot
   see, and to ask for a description if the answer needs it (Q3). Text files
   are readable by every harness.
7. The feed row of a Conversation whose messages carry files shows a
   paperclip tag with the count.

### Technical design

- `ConversationFileRepository` (`src/db/conversation-files.ts`): `addPending`,
  `attach(ids, conversationId, messageId)`, `ofMessages(ids)`,
  `ofConversation(id)`, `sweepPending(before)`.
- `src/runner/attachments.ts`: `classify(name, bytes)` →
  `{ kind, mime } | { refused: string }` (magic bytes for images, UTF-8 and
  NUL check for text), `cleanName`, `store(…)` (write via a temp file and
  rename, `sha256`).
- HTTP:
  - `POST /api/conversation-files` (multipart, one file a request, 25 MB
    body limit): returns `{ id, name, kind, mime, bytes }` or 400 with the
    reason. Pending until a message names it.
  - The three message routes accept `{ message, files?: number[] }`;
    `message` may be empty when `files` is not. Each id must be pending; it is
    attached in the message's transaction.
  - `GET /api/conversation-files/:id`: the bytes, `Content-Type` from the
    row, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`
    (text as `text/plain; charset=utf-8`), `Cache-Control: private,
    max-age=31536000, immutable`.
  - `ConversationMessageDto` gains `files: { id, name, kind, mime, bytes }[]`;
    `ConversationSummaryDto` gains `files: number`.
- Turn (`conversation-runner.ts`): link the Conversation's files into
  `<internal>/files` and mount that folder read-only; `conversationPrompt` adds
  the `Attached:` lines; `conversationSystemPrompt` adds one line per
  harness kind (behavior 6).
- Client: `useAttachments()` (upload queue, paste, drop, picker) in
  `web/features/threads/attachments.ts`, a `ComposerFiles` chip row, and a
  `MessageFiles` view. The pure parts (accept/refuse, the title from files,
  the chip label) are tested with vitest.

## Slice 2: Slack and Telegram files

### Behavior

1. A Slack message with files (`file_share`), in a mention, a DM or a bound
   thread, downloads each file (`url_private_download` with the bot token)
   and attaches it to the Operator's message. It needs the `files:read`
   scope; README's Slack setup adds it.
2. A Telegram photo (largest size) or document is downloaded with `getFile`
   and attached the same way. The caption is the message text. Telegram's bot
   API serves files up to 20 MB; the 10 MB cap applies first.
3. A refused or failed file is said in the chat, by name and reason, and the
   rest of the message goes on. `FILES_UNREAD` and `withUnreadFiles` are
   removed.
4. Without `files:read`, Slack says once per thread "Nakara needs the
   files:read scope to read files" and goes on with the text (Q6). Nakara has
   no Slack scope check in Setup to add it to; the README's Slack setup names
   the scope.
5. Voice notes, video and audio stay out of scope (#182, 2026-12-14): the
   chat says they are not supported.
6. Files go to Conversations only. A Telegram file sent to a Work Item (a
   reply to its message, `#12 …`, `work: …`) is not attached, and the chat
   says the text was sent without it.

### Technical design

- `attachFromChat(store, { conversationId, messageId, name, bytes, source })`
  shared by both bridges (classify, store, attach).
- Slack: check `file.size` before download; one `fetch` per file with
  `Authorization: Bearer <bot token>`; a non-200 or HTML answer (Slack's
  login page when the scope is missing) is a failure, not a file.
- Telegram: `getFile` then
  `https://api.telegram.org/file/bot<token>/<file_path>`; the token never
  reaches a log (as `telegramApi` today).

## Slice 3: carry over to a Work Item

### Behavior

1. Making a Work Item from a Conversation (the web thread, Slack, Telegram,
   `/work`) carries every file of the Conversation (Q5) to the Work Item.
2. The files are copied to the item's internal folder
   (`<item>.nakara/attachments/`) and staged read-only into its workspace as
   `.nakara-attachments/` for every agent, with `COPYFILE_EXCL` and mode 0444,
   kept out of commits (as `.nakara-evidence`).
3. The Foreman's first prompt for the item lists them beside the
   Conversation transcript; the request says "<n> files attached".
4. The Work Item page lists them under the request, with the same views as
   the thread (images as thumbnails, text files as chips).

### Technical design

- `work_item_files(item_id, file_id)` (in migration 032) so the item page can
  list them; the bytes are copied, so deleting the Conversation later keeps
  the item's copies.
- `makeConversationWorkItems` copies after the item is created; a copy that
  fails logs and leaves the Work Item without that file (never blocks the
  Work Item).
- `stageAttachments` beside `stageEvidence`; the workspace's git exclude
  gets `.nakara-attachments/`.
- `GET /api/items/:id/files/:fileId` serves an item's copy.

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Upload flow | (a) Upload each file first, then send the message with ids. (b) One multipart request with text and files. | (a) (Q8) | The chip shows progress and a refusal before Send; a large file never delays the text; one route serves the three composers. |
| Where bytes live | In SQLite, or on disk beside it. | Disk under `workDir` | Backups and SQLite stay small; the turn needs a path to mount. |
| How the Foreman gets images | (a) A file it opens with its own tool. (b) Image blocks in the harness input. | (a) | Works for claude and codex through the tools they already have, needs no stdin format change, and is how the reviewer already reads screenshots. |
| Type check | By name, by the client's MIME, or by content. | Content (magic bytes, UTF-8) | A name or a client MIME is the sender's word; the files are served back to the browser. |
| SVG | Allowed as an image, or refused. | Refused | An SVG served inline runs script in Nakara's origin. |

## Assumptions

- **A1.** One Operator per instance (CONTEXT.md): a file needs no owner.
- **A2.** Files are kept as long as their Conversation; archiving keeps them.
- **A3.** Thumbnails are the original image scaled by CSS; no resized copy is
  stored.
- **A4.** The three slices ship as three PRs, in order, each `(#182)`.

## Open questions

- **Q1. File types.** Proposed: images (png, jpeg, webp, gif) and text files
  (the list above, or any valid UTF-8). Not PDFs, Office files, archives or
  video. Alternative: add PDF now (claude reads PDFs with `Read`; codex and pi
  do not).
- **Q2. Size limits.** Proposed: 10 MB a file, 10 files a message, fixed in
  code. Alternative: an instance setting beside the auto-archive days.
- **Q3. Harnesses that cannot see images (pi, qwen).** Proposed: the image is
  listed with a note that they cannot view it and should ask for a
  description; text files work. Alternative: refuse images in a Conversation
  whose answering Foreman cannot see them.
- **Q4. A message with files and no text.** Proposed: allowed; its
  Conversation is titled by the first file's name until the auto-title.
- **Q5. Which files carry to a Work Item.** Proposed: every file of the
  Conversation. Alternative: only the files of the messages up to the answer
  whose offer made it.
- **Q6. Slack without `files:read`.** Proposed: say it once per thread, go on
  with the text, and show the missing scope in Setup. Alternative: refuse the
  message.
- **Q7. Retention.** Proposed: kept as long as the Conversation (or the Work
  Item, for its copies); no separate expiry. Alternative: delete files of
  archived Conversations after N days.
- **Q8. Upload flow.** Proposed: upload first, then send with ids (see
  Decisions); pending files are swept after 24 hours.

## Out of scope

- Telegram voice notes and other audio or video (Operator, 2026-12-14).
- PDF and Office files (Q1).
- Files in Work Item threads' own composer (a Work Item gets them from its
  Conversation only).
- Files the Foreman or an agent sends back to the Operator.

## Validation criteria

### Slice 1
- Pasting a PNG in the Threads composer shows its thumbnail chip; Send starts
  a Conversation whose first message shows the image; the Foreman's prompt
  names the file and the container can read it, read-only.
- A `.svg`, a renamed binary (`notes.txt` with NUL bytes) and an 11 MB image
  are refused in their chips, by name and reason, and never stored.
- `GET /api/conversation-files/:id` returns the stored type with `nosniff`; a
  pending file of another message cannot be attached twice.
- Pending files older than 24 hours are gone after the sweep, rows and bytes.

### Slice 2
- A Slack DM with a screenshot and "fix this" attaches the image; without
  `files:read` the thread says so once and the text still asks.
- A Telegram photo with a caption attaches the largest size; a voice note is
  answered "not supported".

### Slice 3
- A Work Item made from a Conversation with a screenshot has it in
  `.nakara-attachments/`, read-only, out of its commits, and listed on its
  page.

### Done when (from #182)
- A screenshot of a broken screen plus "fix this" leads to an offer that
  names the right file.
