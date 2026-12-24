# Connector Hub: add, sign in to, test and watch Connectors in a few clicks (#243)

> **Status: DRAFT, waiting for the Operator's approval.** The proposed answer
> to each [open question](#open-questions) (Q1–Q6) becomes the decision
> unless the Operator changes it. Q1 and Q3 change decisions made in #188
> (Q5 and A1 there).

Part of Epic #241. Builds on #188.

## Summary

Connectors (#188) work, but they still take a terminal to set up:

- a secret's value goes into the mode-600 secrets file by hand;
- there is no way to check that a Connector starts and serves its tools
  until a Conversation needs it;
- its health shows only as its last read, one factory at a time;
- hosted servers that sign in with OAuth (Linear, Notion, Sentry, GitHub's
  remote server) are out of reach.

The Connector Hub makes a Connector a few clicks: pick it, paste a key or
sign in, **Test**, approve. Afterwards, Home and the Health panel show which
Connectors are healthy and what they are used for.

Four slices, four PRs:

1. **Secrets from the UI**, and **Test**.
2. **Health and usage**, on the factory tab, Home and the Health panel.
3. **OAuth sign-in** for hosted MCP servers.
4. **More servers**: the MCP Registry and pasted configs.

## How the area works today

- **Declaring.** A factory MCP server with `conversation: true` is a
  Connector. `agents: false` keeps it out of agent runs. `{{NAME}}` in env
  or headers refers to a named secret, and `egress` lists the hosts it calls
  (`src/definition/schema.ts`).
- **The tab and Home.** The factory's **Connectors** tab
  (`web/routes/f.$slug.connectors.tsx`) and `/home/connectors` list
  Connectors and add from the catalog or a custom form. They write
  `factory.yaml` through `src/web/connectors.ts`. A widening waits for
  approval in place.
  - `ConnectorDto` carries the secret names, `missingSecrets`, the
    secrets-file path and `lastRead` (the last turn's `GateStatus`: tools
    offered and withheld, or an error).
- **Catalog.** `src/definition/connector-catalog.ts` has eight pinned
  entries: GitHub, Sentry, Linear, Notion, Postgres, Grafana, Brave and
  Context7. Each entry has a `where` for its secret.
- **Secrets.** `src/secrets.ts` reads a dotenv file. It refuses a file open
  to group or others. Nakara never writes it (#188, Q5). Values reach only
  the turn's gate, by name (ADR 0005).
- **The gate.** `src/mcp/read-only-gate.ts` runs in the sandbox. It starts
  each Connector, calls `tools/list`, and offers only the listed tools that
  the server marks `readOnlyHint: true`.

## Slice 1: Secrets from the UI, and Test

### Behavior

1. Each missing secret on a Connector (and in the catalog's add form) gets a
   **write-only field**: paste the value, then Save (Q1).
   - Nakara appends or replaces `NAME=value` in the secrets file and keeps
     mode 600.
   - The field then shows "set", with when it was set, never the value.
   - **Replace** sets a new value.
   - **Remove** takes the name out, if no server still refers to it;
     otherwise it lists which servers do.
2. **Test** on a Connector runs the gate for that Connector alone, in the
   Foreman's runner and network, as a Conversation turn would. No model
   runs, so it costs nothing. Within 30 s it reports one of:
   - **OK**: the tools it serves. Each tool is marked read-only or "not
     marked read-only by its server", and offered or withheld. The time the
     test took is shown.
   - **Failed**: why, in the Operator's words. For example: the secret
     `SENTRY_TOKEN` is missing; host `mcp.sentry.dev` is not allowed; the
     server answered 401 (check the token); the command `npx` is not in the
     runner image.
3. **Test** runs on its own after a secret is saved, and before the Approve
   button of a change that adds a Connector, so the Operator approves one
   that works. The result does not block approval.
4. The catalog add form offers **Test** before Save, against the values
   typed in so far. The secret is saved first, because the test reads it
   from the file.

### Technical design

- `src/secrets.ts`: `writeSecret(path, name, value)` and
  `removeSecret(path, name)`.
  - The new file is written to a temporary file in the same folder, created
    with mode 600, and renamed over the old one. Other lines and comments
    are kept.
  - A name must match `^[A-Z][A-Z0-9_]*$`. A value with a newline is
    refused.
  - Every write is logged with the name, never the value.
- `secrets_meta` table: `name` and `set_at`, so the UI can show when.
- `POST /api/connectors/:name/test` and `POST /api/connectors/test` (a
  draft, from the add form). Both run
  `conversationRunner.testConnector(factory, server)`:
  - a container from the Foreman's image, on the egress network the turn
    would get;
  - the gate in a `--list-only` mode that prints `GateStatus` and exits.

  The result is stored as `lastRead`, which marks it a test.
- `PUT /api/secrets/:name` and `DELETE /api/secrets/:name`. Neither ever
  returns a value. `GET /api/secrets` returns names, `set_at`, and which
  servers use each.

## Slice 2: Health and usage

### Behavior

1. Each Connector shows a **health** dot and line:

   | Health | When |
   | --- | --- |
   | `ok` | its last read or test served tools |
   | `failing` | its last read or test failed |
   | `untested` | never read |
   | `waiting` | waiting for approval |

   The line says when, for example "ok · read 12 min ago" or "failing since
   09:14: 401 from mcp.sentry.dev".
2. **Usage** over the last 7 days, per Connector:
   - tool calls, by tool;
   - Conversations that used it, with the latest few as links;
   - errors.

   Agents' calls are counted too, where the harness reports MCP tool calls
   (claude, qwen and pi report them; codex takes no MCP).
3. `/home/connectors` becomes the **Hub**:
   - every Connector across factories, grouped by catalog entry, with health
     and usage;
   - failing ones first;
   - from one row, **Test** in each factory, or add it to more factories.
4. The top bar's Health panel gains a **Connectors** line: "All N healthy",
   or "Sentry failing in harbor" linking to the Hub.

### Technical design

- `connector_calls` table: `factory_id`, `connector`, `tool`, `run_id`,
  `ok`, `at`. It is filled from the turn's tool meta and, for agent runs,
  from the harness's tool-use events, with the same `mcp__<server>__<tool>`
  parsing as `toolLabel`. A row older than 30 days is pruned.
- `ConnectorDto` gains `health`, `healthSince` and `usage` (counts only).
- The Health panel reads a `connectors` summary from `/api/status`.

## Slice 3: OAuth sign-in

### Behavior

1. A catalog entry whose vendor runs a hosted MCP server with OAuth (Linear
   `mcp.linear.app`, Notion `mcp.notion.com`, Sentry `mcp.sentry.dev`,
   GitHub's remote server) offers **Sign in with <vendor>** beside the token
   field.
2. Sign-in opens the vendor's consent page in the Operator's browser. The
   vendor redirects back to Nakara, and the Connector shows "signed in as
   <account> · expires …".
3. Nakara refreshes the access token before a turn or test needs it. A
   refresh that fails marks the Connector `failing: sign in again`, with a
   **Sign in** button. The Inbox shows it once.
4. **Sign out** revokes the token at the vendor where it can, and removes it
   from the secrets file.
5. The Conversation still gets only read tools through the gate. Signing in
   widens nothing by itself: the Connector's reach lines wait for approval
   as before.

### Technical design

- Nakara is an OAuth 2.1 public client, following the MCP authorization
  spec:
  - it discovers the server's metadata
    (`/.well-known/oauth-protected-resource`, then the authorization
    server's);
  - it registers dynamically where the server allows it, or uses a client id
    the catalog pins;
  - it uses PKCE (S256) and a `state` bound to the Operator's cookie.
- The redirect URI is `<origin>/api/connectors/oauth/callback`. The origin
  is the one the browser used, so it works on loopback, through
  `NAKARA_ALLOW`, or through `publicUrl`. Nakara needs no public route: only
  the Operator's browser follows the redirect.
- The tokens are stored in the secrets file as named secrets:
  - `<NAME>_OAUTH_ACCESS` and `<NAME>_OAUTH_REFRESH`;
  - the expiry, in `secrets_meta`.

  The Connector's header is `Authorization: Bearer {{<NAME>_OAUTH_ACCESS}}`,
  so ADR 0005's rule holds: a secret reaches a turn only by name.
- The refresh runs on the host before the container starts. The refresh
  token never enters the sandbox.
- The vendor's hosts are added to the Connector's `egress` as today.
- `connectors/oauth.ts`, with tests against a fake authorization server.

## Slice 4: More servers

### Behavior

1. **Browse the MCP Registry.** The add form searches
   `registry.modelcontextprotocol.io` by name and shows:
   - the publisher and version;
   - the transport;
   - the secrets the server declares;
   - a warning that the entry is not checked by Nakara.

   Adding one pins its version and fills the form as a catalog entry would.
2. **Paste a config.** Pasting an `mcpServers` JSON block, as Claude Desktop
   and Cursor document it, fills the custom form. Literal secret values in
   `env` or `headers` become secret fields, saved through slice 1 and never
   written to `factory.yaml`.
3. The Hub shows a Connector added this way with an "unverified" chip until
   it has passed a test.

### Technical design

- `GET /api/connectors/registry?q=` proxies the Registry from the host,
  cached for 10 min. The Registry's host is called by Nakara, never by the
  sandbox. The call is off when `NAKARA_OFFLINE` is set.
- `parseMcpConfig(json)` maps the JSON to `{server, secrets}`, replacing
  each literal value with `{{NAME}}`.

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Where secret values live | The secrets file, or an encrypted table in the database | The file | One store, one rule (ADR 0005). Backups and Litestream never carry the values; the file is not in the database. |
| What Test runs | A model turn, or the gate alone | The gate alone | It costs nothing, takes seconds and checks exactly what a turn would get. |
| OAuth tokens | Held in memory, or in the secrets file | The secrets file | They survive a restart. The sandbox gets them by name like any secret, and the refresh token stays on the host. |
| The Hub's home | A new top-level page, or `/home/connectors` | `/home/connectors` | It is already the cross-factory list. The Hub makes it richer. |

## Assumptions

- **A1.** The Operator's browser can reach Nakara, which is how the web UI
  works today. That is all an OAuth redirect needs.
- **A2.** A vendor's hosted MCP server follows the MCP authorization spec.
  One that does not keeps its token-based route.
- **A3.** Write tools in a Conversation stay out (ADR 0007). The Hub changes
  how a Connector is set up, not what a Conversation may do with it.

## Open questions

- **Q1. Secret values in the UI** (reverses #188, Q5). Proposed: a
  write-only field that writes the secrets file. Alternative: keep the file
  hand-edited, and have the UI show the line to add.
- **Q2. Test before approve.** Proposed: Test runs on its own and shows its
  result beside Approve, without blocking it. Alternative: Approve stays off
  until a test passes.
- **Q3. OAuth** (reverses #188, A1). Proposed: in scope, as slice 3, for
  Linear, Notion, Sentry and GitHub. Alternative: keep token-only servers.
- **Q4. Usage from agent runs.** Proposed: count agent runs' Connector calls
  too, where the harness reports them. Alternative: Conversations only.
- **Q5. The Registry.** Proposed: searchable, with entries marked unchecked
  and pinned when added. Alternative: the curated catalog only, extended by
  PRs.
- **Q6. Health alerts.** Proposed: a failing Connector shows in the Health
  panel and once in the Inbox, with no Telegram or Slack message.
  Alternative: also notify through the factory's notification settings.

## Out of scope

- Write tools in a Conversation; Connectors in Slack or Telegram answer text.
- Agent Skills and plugins packs. A later spec in Epic #241 covers them.
- A hosted marketplace; sharing Connectors between Nakara instances.

## Validation criteria

### Slice 1
- Pasting `SENTRY_TOKEN` writes the secrets file with mode 600, keeps its
  other lines, and no response or log carries the value.
- Test on a Sentry Connector with a wrong token reports the 401 within
  30 s, and starts no model.
- Test lists `update_issue` as withheld, not read-only.
- A missing `npx` in the runner image is named as the cause.

### Slice 2
- After a Conversation uses `search_issues` twice, the tab shows 2 calls and
  links the Conversation.
- A failing Connector shows in the Health panel and first in the Hub.

### Slice 3
- Against a fake authorization server: sign-in completes with PKCE, and
  tokens land in the secrets file by name.
- A refresh happens before an expired token's turn, and the refresh token
  never enters the container.
- A failed refresh shows "sign in again".

### Slice 4
- A Registry entry fills the form with a pinned version and an unverified
  chip.
- A pasted Claude Desktop config with a literal key becomes a secret field,
  and `factory.yaml` holds only `{{NAME}}`.
