# The Foreman remembers: earlier Conversations and learnings (#184)

> **Status: APPROVED by the Operator (2026-12-20).** The proposed answer to
> each [open question](#open-questions) (Q1–Q5) stands as the decision: a
> factory's own and its Home Conversations, every word must match, the latest
> 300 indexed, every approved lesson in the system prompt, and a `c#12`
> transcript in the prompt.

## Summary

Each Conversation starts from zero. The Foreman cannot build on yesterday's
brainstorm unless the Operator pastes it again. This work gives the Foreman in
a Conversation three new things to read:

1. **Earlier Conversations**, through two read-only MCP tools:
   `search_conversations` and `get_conversation`.
2. **A reference `c#12`** in the Operator's message: the turn gets that
   Conversation in its prompt, and the web shows it as a link.
3. **The factory's learnings**: the lessons approved for its agents, in the
   Conversation's system prompt too.

Two slices, two PRs:

1. **Search and learnings**: the conversation index, the two tools, the
   learnings in the system prompt.
2. **`c#12` references**: the prompt, the link in the web thread and in
   Slack/Telegram text.

Part of Epic #185 (the Foreman as a chat bot). ADR 0007 stays in force: every
new tool only reads; nothing changes another Conversation.

## How the area works today

- **The Conversation MCP** (`src/mcp/conversationMcp.ts`) is a stdio server
  the harness starts **inside the turn's container**. It has no database: it
  answers from `state.json`, a snapshot the runner writes into the turn folder
  before the turn (`ConversationSnapshot`, `src/mcp/types.ts`): the factory,
  its Daily Budget, its Work Items, its agents, GitHub. Its one other tool,
  `offer_work_item`, writes `offer.json`.
- **The prompt** (`conversationPrompt`) holds this Conversation's messages
  only: the last 40 for a fresh session, each cut to 8 000 characters.
- **Learnings.** A reflect run proposes lessons; the Operator approves them
  in the Inbox; `appendLearning` writes them to the definition's
  `skills/learnings/SKILL.md` (at most 50 lessons of 1 to 3 lines, 200
  characters each). Work Item agents get it through their skills block. The
  Conversation's system prompt does not mention it, although the definition
  folder is mounted read-only in the turn.
- **Transcript.** `transcript(store, id)` (`src/web/conversations.ts`)
  already renders a Conversation as text for a Work Item (#180), cut to its
  newest `TRANSCRIPT_CHARS`.

## Slice 1: search and learnings

### Behavior

1. The Foreman has two more read tools in a Conversation:
   - `search_conversations({ query?, before?, after?, limit? })`: the
     Conversations it may read (Q1), newest activity first, each with id,
     title, dates, whether archived, the Work Items made from it and the best
     matching lines. `query` matches words in the title and the messages,
     case and accents ignored, every word must match (Q3). With no query it
     lists the latest ones, so "kemarin" works through `after`.
   - `get_conversation({ id })`: one Conversation as a transcript (the same
     text a Work Item gets, #180), with its title, dates, files' names and
     Work Items.
2. The tools never return this Conversation itself (the Foreman already has
   it), nor one it may not read (Q1).
3. The system prompt says: when the Operator refers to an earlier talk ("the
   idea from yesterday", "as we discussed"), search first, read the match,
   and say which Conversation it built on (`c#12`, title).
4. The system prompt lists the factory's approved lessons (Q4), as
   "Lessons this factory learned; follow them when you offer work". A Home
   turn gets the lessons of the factory whose Foreman answers.

### Technical design

- The runner writes `conversations.json` beside `state.json` in the turn
  folder: the readable Conversations, newest activity first, at most 300
  (Q2), each `{ id, title, factory, createdAt, updatedAt, archived,
  workItems, transcript }`, the transcript cut to 12 000 characters (its
  newest end). `NAKARA_CONVERSATIONS` names it for the MCP server, as
  `NAKARA_STATE` names the snapshot.
- `src/mcp/conversation-search.ts`: pure `searchConversations(index, args)`
  (normalize with NFKD, drop marks, lower case; every query word must occur;
  rank by words in the title, then by matches, then by recency; up to three
  snippet lines around matches, 160 characters each). Tested without a
  server.
- `conversationSystemPrompt` gains the memory paragraph and a learnings
  block read from `<def.root>/skills/learnings/SKILL.md` (the list items
  only; nothing when the file is missing).
- The index is written per turn. Its cost is one query and a file of at most
  a few megabytes; no new table, no embedding, no model call.

## Slice 2: `c#12` references

### Behavior

1. A message that names `c#12` (word-bounded, any author) gives the turn that
   Conversation, as `get_conversation` would, under the message, cut to
   6 000 characters: "c#12 is the Conversation "<title>" (<date>):
   <transcript>". At most 3 references a message are read; the rest are
   named only.
2. A reference the Foreman may not read, or to no Conversation, is named as
   such in the prompt ("c#99: no such Conversation in this factory").
3. In the web thread, the feed row and the Work Item page, `c#12` is a link
   to that Conversation (its factory's Threads, or Home). In the composer,
   ⌘K's Conversations group (#183) inserts nothing: the Operator types it.
4. The Foreman's answers write `c#12` for an earlier Conversation, so the
   link works both ways. Slack and Telegram show it as text with the web
   link after it.

### Technical design

- `conversationRefs(text)` in `src/domain/` (shared by server and web):
  `/(?<![\w#])c#(\d+)\b/g`.
- `conversationPrompt` takes the referenced transcripts from the runner, which
  reads them under the same rule as the index (Q1).
- The web renders refs in `MarkdownText` and plain message text through one
  `ConversationRef` component (`/f/<slug>/threads?conversation=12` or
  `/home?conversation=12`; the server adds `refs: { id, title, factory }[]`
  to a message DTO so the client needs no extra request).

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Where search runs | (a) In the MCP server over an index file in the turn. (b) A database opened by the MCP server. (c) A Nakara HTTP endpoint the container calls. | (a) | The MCP server runs in the container with no database and no route to Nakara; a file in the turn folder is how the snapshot already gets there, and it is read-only by construction. |
| How it matches | Words, or embeddings. | Words | No model call or new dependency; the Foreman writes the query and can try again with other words. Embeddings can come later behind the same tool. |
| Learnings | In the system prompt, or a path to read. | In the prompt | At most 50 short lessons; every harness reads them without a tool call. |
| `c#` syntax | `c#12`, `#c12`, a link. | `c#12` | As the issue says; `#12` stays a Work Item. |

## Assumptions

- **A1.** Archived Conversations are searchable: archiving hides from the
  feed, not from memory.
- **A2.** A Conversation's files (#182) are named in the transcript but not
  mounted for another Conversation's turn.
- **A3.** The two slices ship as two PRs, each `(#184)`.

## Open questions

- **Q1. What a Foreman may read.** Proposed: in a factory Conversation, the
  Conversations of that factory and the Home Conversations it took part in;
  at Home, every Conversation (as the issue says). Alternative: a factory
  Conversation reads only its own factory's.
- **Q2. Index size.** Proposed: the 300 latest Conversations, each cut to
  12 000 characters. Alternative: all of them, cut shorter.
- **Q3. Matching.** Proposed: every word must match (AND), accents and case
  ignored. Alternative: any word (OR), ranked by how many match.
- **Q4. Learnings in Conversations.** Proposed: all approved lessons of the
  answering factory, in the system prompt. Alternative: only when the Foreman
  offers work (a note in `offer_work_item`'s description).
- **Q5. `c#12` reach.** Proposed: the referenced Conversation goes in the
  prompt (cut to 6 000 characters, at most 3). Alternative: only named, and
  the Foreman calls `get_conversation` itself.

## Out of scope

- Semantic (embedding) search.
- Memory across factories beyond Q1's rule.
- The Foreman writing to memory (notes, pinned facts): only Conversations and
  approved lessons are remembered.
- Work Item agents searching Conversations.

## Validation criteria

### Slice 1
- `searchConversations` finds "ide soal onboarding" in a Conversation titled
  "Onboarding brainstorm" whose messages say "onboarding", with accents and
  case ignored; it ranks a title match first; `after` keeps yesterday's only.
- A turn's `conversations.json` holds only readable Conversations, never the
  current one, at most 300; the MCP server answers both tools from it.
- The system prompt lists approved lessons, and has none when the file is
  missing.

### Slice 2
- A message "lanjutkan c#12" puts Conversation 12's transcript in the prompt;
  `c#999` says there is none; a fourth reference is named only.
- `c#12` is a link in the thread, the feed row and the Work Item page.

### Done when (from #184)
- "Lanjutkan ide kemarin soal X" finds the right Conversation without an id.
