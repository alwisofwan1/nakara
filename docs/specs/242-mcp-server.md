# Nakara MCP server: use the factories from any MCP client (#242)

> **Status: DRAFT, waiting for the Operator's approval.** The proposed answer
> to each [open question](#open-questions) (Q1–Q6) becomes the decision
> unless the Operator changes it.

Part of Epic #241.

## Summary

The Operator spends most of the day in a coding assistant: Claude Code,
Cursor, Claude Desktop or Codex. All of them speak MCP. Nakara can be reached
only from its web UI, Slack and Telegram, so asking a Foreman, starting a
Work Item or approving a Spec means leaving the editor.

Nakara serves MCP at **`/mcp`** (Streamable HTTP). A client proves it is the
Operator with an **Access Token**: named, scoped (`read` or `act`),
revocable, and shown once. With it, the client can:

- read what the web UI shows (factories, Work Items, the Inbox, pull
  requests, Conversations, the Report);
- ask a Foreman, which starts or continues a Conversation;
- act as the Operator: create a Work Item, approve or reject a Spec, answer
  a question, stop, retry, cancel.

Each action goes through the code path the web UI and the bot commands
(#181) already use. Policy, Budget, Spec approval and the human merge hold.

Three slices, three PRs:

1. **Access Tokens and read tools.**
2. **Operator actions**, with their audit trail.
3. **Settings → Access**: tokens and a setup snippet per client.

## How the area works today

- **Proof (ADR 0004).** Every request outside `/healthz`, `/metrics` and the
  GitHub webhook must carry the one Operator token (`dataDir/token`), as the
  `nakara_token` cookie or `Authorization: Bearer`, or a Cloudflare Access
  JWT. The middleware also checks two things first:
  - the `Host` must be ours;
  - the peer must be loopback or listed in `NAKARA_ALLOW`.

  It then refuses a cross-origin `Origin` on writes
  (`src/web/server.ts:136-213`). The token is all or nothing, and the only
  way to revoke it is to rotate it, which signs out every browser and bot.
- **MCP inside Nakara.** `@modelcontextprotocol/sdk` is a dependency, used
  only for stdio servers inside a Run's sandbox:
  - `factoryMcp.ts`: Foreman actions, written to an actions file;
  - `conversationMcp.ts`: Conversation read tools over a snapshot;
  - `readOnlyGate.ts`: the gate for Connectors.

  Nothing serves MCP to the outside.
- **Read models with text answers.** `answerCommand`
  (`src/web/commands.ts`) already answers `/inbox`, `/prs`, `/status`,
  `/report` and acts on `/approve`, `/answer`, `/changes` and `/stop`, for
  Slack and Telegram. The JSON API has the same reads (`/api/items`,
  `/api/items/:id`, `/api/conversations…`, `/api/timeline`) and the writes
  (`POST /api/approvals/:id`, `/api/items/:id/retry|cancel`,
  `/api/f/:slug/conversations`, `/api/conversations/:id/messages`, new work).
- **Intake.** `work_items.source` is one of `manual`, `github`, `schedule`,
  `telegram`, `slack` or `conversation` (`src/db/items.ts`).

## Slice 1: Access Tokens and read tools

### Behavior

1. An **Access Token** has:
   - a name ("Claude Code on the laptop");
   - a scope: `read`, or `act` (read and act);
   - the factories it reaches: all of them, or the ones listed (Q2);
   - a creation time, a last-used time and last-used client, and an
     optional expiry.

   Its value (`nk_…`, 32 random bytes) is shown once. Nakara keeps only a
   hash.
2. An Access Token proves the Operator **only on `/mcp`**. On any other path
   it is refused with 401, so a leaked one cannot read logs or settings
   through the JSON API (Q1). The Operator token and the Access JWT keep
   working on `/mcp`, with `act` scope over every factory.
3. `/mcp` keeps every check ADR 0004 makes before the proof: Host, peer
   allow list and Origin. A request with an `Origin` that is not ours is
   refused, which stops a web page reaching a local Nakara through the
   browser. A remote client reaches Nakara as the web UI does: on loopback,
   through `NAKARA_ALLOW`, or through `publicUrl` behind Cloudflare Access
   or a tunnel.
4. **Read tools**, each annotated `readOnlyHint: true`:

   | Tool | Answers |
   | --- | --- |
   | `list_factories` | slug, name, paused, open, needs you, spent today |
   | `factory_status` | one factory: stages, agents at work, daily budget |
   | `inbox` | what needs the Operator, as the Inbox shows it |
   | `list_work_items` | by factory, stage, status, text; newest first, paged |
   | `get_work_item` | header, facts, conversation (messages, run summaries), open ask |
   | `list_pull_requests` | open PRs by factory, with CI and review state |
   | `search_conversations` | as #184's search |
   | `get_conversation` | messages, with the newest answer complete |
   | `report` | today's numbers, as `/report` |

   - Each answer is Markdown for the model to read, plus `structuredContent`
     carrying the same DTO the web UI uses, and a `url` to the web page when
     `publicUrl` is set.
   - Long lists are paged (`cursor`).
   - A run log is not returned whole. `get_work_item` names the runs, and the
     link opens them.
5. A token listing factories sees only those. Others are left out of every
   list, and naming one returns "not found", not "forbidden".
6. Each call updates the token's last use and counts toward
   `nakara_mcp_calls_total{tool,outcome}` in `/metrics`. Calls are limited
   per token (Q5). Over the limit, the call answers with an MCP error that
   says when to retry.

### Technical design

- `src/web/mcp.ts`: the `/mcp` routes, mounted before the token middleware
  but after the Host and peer checks, which move into a shared
  `guard(c)`. It runs a stateless `StreamableHTTPServerTransport` with
  `sessionIdGenerator: undefined` and JSON responses (`enableJsonResponse`)
  over `c.env.incoming` / `c.env.outgoing`.
  - One `McpServer` per request, built for the token's scope and factories,
    so a tool outside the scope is never listed.
  - `GET /mcp` answers 405: there are no server-sent notifications in
    slice 1.
- `src/mcp/operator-tools.ts`: the tool definitions. They call the read
  models the JSON API uses (`itemsDto`, `itemDetail`, `inboxDto`, the PR
  read model, `searchConversations`, `reportData`), not the JSON API over
  HTTP. `answerCommand`'s formatting functions are reused for the Markdown
  answers.
- **Migration:** a new `access_tokens` table with these columns:
  `id`, `name`, `hash` (SHA-256), `scope`, `factories` (JSON or null),
  `created_at`, `expires_at`, `last_used_at`, `last_client`, `revoked_at`.
  The token is compared by hash in constant time.
- `clientInfo.name` from `initialize` is kept as `last_client`.

## Slice 2: Operator actions

### Behavior

1. With an `act` token, the client also gets these tools. Each is annotated
   with `destructiveHint` and `idempotentHint` as it applies.

   | Tool | Does | Same path as |
   | --- | --- | --- |
   | `ask_foreman` | starts a Conversation in a factory, or continues one; waits up to `wait` seconds (default 60) for the answer | Ask the Foreman |
   | `create_work_item` | a Work Item from a request, with repo, budget and spec rule as New work allows | New work dialog |
   | `work_item_from_conversation` | accepts an offer, or drafts one with `/work` | Make it a Work Item |
   | `approve_spec` / `request_changes` | the item's open Spec approval | `/approve`, `/changes` |
   | `answer_question` | the item's open question, by option or text | `/answer` |
   | `retry` / `raise_budget` | as the failed card's buttons | item card |
   | `stop` / `cancel_work_item` | stop its runs; cancel the item | `/stop`, Cancel |

2. **`ask_foreman`** returns one of two things:
   - the answer, once the turn ends within `wait`;
   - `{ conversation, status: "answering" }`, which the client follows with
     `get_conversation`.

   Either way it returns the Conversation's id and link. The Foreman answers
   with the same read-only tools as in the web UI (ADR 0007).
3. **Merge is not offered** (Q3). A Pull Request is merged by a human on
   GitHub or in the web UI, so an assistant cannot merge on its own.
4. **Audit.** Each action is recorded where the web UI's would be, with the
   token named, for example "You via Claude Code (laptop)". The record is:
   - a Message, or an Event line, in the Work Item's thread;
   - a line in the Conversation;
   - the approval's resolved line.
5. **Intake.** A Work Item created through `/mcp` has the intake `mcp`, with
   the token's name as its `source_ref` (Q4). Its Requester is the Operator.
6. An action that Policy refuses returns the same reason the web UI shows,
   as an MCP tool error. Examples: the factory is paused, the budget is
   exhausted, the approval is already answered.

### Technical design

- Each tool calls the function behind the route it mirrors:
  - `createWorkItem`, as `newWork.ts:149-260` does;
  - `answerApproval`, used by `POST /api/approvals/:id`;
  - the conversation service's `start` and `send`, and `retry`, `cancel`,
    `stopRuns`.

  These are extracted where they still live in a route handler, so the
  route and the tool share one function and one test.
- **Actor.** `actor: { kind: "operator", via: "web" | "telegram" | "slack" |
  "mcp", token?: string }` goes to the functions that record. Today's
  callers pass `via` as they do now.
- **Migration:** `work_items.source` gains `mcp`. CONTEXT.md's **Intake**
  gains "MCP".
- `ask_foreman` waits on the Conversation's event bus, the one SSE uses,
  for the turn's end, up to `min(wait, 120)` seconds.

## Slice 3: Settings → Access

### Behavior

1. Settings gains **Access**, which lists the Access Tokens: name, scope,
   factories, created, last used (time and client), expiry, and Revoke.
2. **New token** takes a name, a scope, factories and an expiry. It shows the
   value once, with a copy button, and a snippet for each client:
   - Claude Code: `claude mcp add --transport http nakara <url>/mcp --header "Authorization: Bearer <token>"`;
   - Cursor and Claude Desktop: the `mcpServers` JSON;
   - Codex: the `config.toml` block.

   `<url>` is `publicUrl`, or the address the browser used.
3. **Revoke** takes effect on the next call.
4. The Health panel in the top bar shows "MCP: N tokens, last call 3 min ago"
   once a token exists.

### Technical design

- `GET /api/access-tokens`, `POST /api/access-tokens` (returns the value
  once), `DELETE /api/access-tokens/:id`. These are JSON API routes, so only
  the Operator token or Access JWT can call them, never an Access Token
  (slice 1, rule 2).
- `web/routes/settings.access.tsx` (or a section of Settings, as DESIGN.md
  places it).

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Transport | stdio wrapper (`npx nakara-mcp`), or Streamable HTTP served by Nakara | HTTP | Nakara already runs as a server. Every target client speaks HTTP with a header, and there is nothing to install. |
| Proof | The one Operator token, or scoped Access Tokens | Scoped tokens | An assistant's config file is a weaker home than a browser cookie. A token that only reads, reaches one factory and can be revoked alone limits what a leak costs. |
| Session | Stateful sessions with notifications, or stateless | Stateless | Answers are short, and `ask_foreman` polls. Nothing to clean up, and it survives a restart. |
| Where tools read | The JSON API over HTTP, or the read models directly | Read models | One process, no second auth hop, and one DTO for both. |

## Assumptions

- **A1.** The Operator is still the only user. An Access Token is the
  Operator, acting through a tool, not another person.
- **A2.** A client reaches Nakara the way the browser does. Nakara opens no
  new port and adds no public route.
- **A3.** OAuth for MCP clients (the MCP authorization spec) is out of scope.
  Bearer tokens are what all four target clients support today.

## Open questions

- **Q1. Where an Access Token works.** Proposed: only on `/mcp`.
  Alternative: on the JSON API too, for scripts.
- **Q2. Factory scope.** Proposed: all factories by default, with the option
  to list some. Alternative: always list them.
- **Q3. Merge.** Proposed: not offered; merging stays a human's click.
  Alternative: `merge_pull_request` with `act` scope, behind
  `destructiveHint`.
- **Q4. Intake.** Proposed: a new intake `mcp`. Alternative: `manual`, with
  the token in `source_ref`.
- **Q5. Rate limit.** Proposed: 120 calls per minute per token, and at most
  2 `ask_foreman` calls per minute. Alternative: no limit; the Daily Budget
  already caps cost.
- **Q6. A CLI.** Proposed: out of scope. With a token, `curl` against `/mcp`
  or any MCP CLI works. Alternative: a thin `nakara` CLI
  (`ask`, `new`, `inbox`, `approve`) over the same tools, as a fourth slice.

## Out of scope

- OAuth sign-in for MCP clients; more than one user.
- Merging, Definition writes, Settings and Connector changes over MCP.
- MCP resources, prompts and server notifications (a later slice could add
  `nakara://items/41` resources and live notifications).

## Validation criteria

### Slice 1
- A `read` token:
  - lists `inbox`, `get_work_item` and the other read tools, and no action
    tool;
  - gets 401 on `/api/items`.
- A token listing `harbor` does not see `default` in `list_factories`, and
  gets "not found" for a `default` item.
- A revoked or expired token gets 401. A request with a foreign `Origin`
  gets 403, and so does one with an unknown Host.
- No answer carries a secret, a header value or a whole run log.
- `claude mcp add --transport http …` against the fixture server lists the
  tools, and `inbox` answers.

### Slice 2
- `approve_spec` on a waiting Spec approves it. The thread shows "You via
  <token>". A second call answers "already answered".
- `create_work_item` on a paused factory returns Policy's reason.
- An item created through MCP has the intake `mcp`.
- `ask_foreman` with `wait: 5` on a slow turn returns `answering`, and
  `get_conversation` later returns the answer.
- No tool merges.

### Slice 3
- A new token's value is shown once and never returned again.
- Revoke takes effect on the next call. The snippets carry the right URL.
