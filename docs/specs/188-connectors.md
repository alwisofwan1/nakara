# Connectors: MCP servers the Foreman can read in a Conversation (#188)

> **Status: APPROVED by the Operator (2026-12-20).** The proposed answer to
> each [open question](#open-questions) (Q1–Q5) stands as the decision:
> agents keep a Connector unless `agents: false`; a tool without
> `readOnlyHint: true` is never offered; hosts go to the Conversation's egress
> only; all eight catalog entries; secret values only in the secrets file.

Part of Epic #185.

## Summary

A Conversation answers from Nakara's own state and GitHub's CLI. It cannot
read the systems a team works in: Sentry, Linear, Notion, a database, Grafana.
Agents already reach those through the MCP servers a factory declares, with
named secrets, the runner's egress allowlist and the Operator's approval of
any widening (ADR 0005). A Conversation gets none of them (ADR 0007).

A **Connector** is one of those MCP servers, also offered to the
Conversation, and only its read tools. The Operator adds one from a catalog
on the factory's new **Connectors** tab or from Home. The tab writes the
Definition, and the change waits for the Operator's approval like any other.
An answer's tool chips name the Connector each tool came from.

Three slices, three PRs:

1. **Conversation turns get Connectors**: the Definition marks a factory MCP
   server for the Conversation; a gate lets only its read tools through; the
   chips name it.
2. **The Connectors tab**: the factory's Connectors, a catalog and a custom
   form that write `factory.yaml`, and the approval in place.
3. **Home connectors**: every factory's Connectors on one page, and adding
   one to several factories at once.

## How the area works today

- **Declaring a server.** `factory.yaml` has `secrets` and `mcpServers`
  (`src/definition/schema.ts:122-123`). Each server is `{command, args, env,
  tools}` or `{url, headers, tools}`. `{{NAME}}` in env or headers is a named
  secret from the mode-600 secrets file. `tools` lists the tools the Foreman
  may call. Agent and `agentDefaults` frontmatter may add their own servers
  (`load.ts:689-709`).
- **Validation** (`load.ts:710-838`):
  - a url server's host must be in its runner's `egress.allow`;
  - a Foreman server must list its `tools`;
  - a tool that looks like a write (`writesLike`) is an error without a
    sandbox;
  - codex cannot take MCP servers.
- **Approval.** `reachOf` (`src/definition/reach.ts`) turns the Definition
  into lines (`<agent> · <server> · tool T`, `runner R · egress H`, …). A
  reload that adds lines is held until the Operator approves them on the
  Definition page (`definition-service.ts:341-462`).
- **A Conversation turn** (`conversation-runner.ts`):
  - runs the Foreman's runner image and egress network;
  - its only MCP server is `nakara` (`src/mcp/conversationMcp.ts`);
  - `allowedTools` is the fixed `CONVERSATION_TOOLS`;
  - `permissionMode: dontAsk`.

  It reads no secrets.
- **Chips.** An answer's `meta.tools` counts tools by name. `toolLabel`
  (`conversation-thread.tsx:389`) drops the `mcp__<server>__` prefix, so the
  server is not shown.
- **Tabs.** `ChannelHeader` (`web/app/channel-header.tsx:116-158`): Threads,
  Activity, Blueprint, Agents, Automations, Definition, Settings.
- **Writes.** `src/definition/write.ts` writes agents and factory fields but
  keeps `mcpServers` and `secrets` as they are: nothing writes them yet.

## Slice 1: Conversation turns get Connectors

### Behavior

1. A factory MCP server (in `factory.yaml`, not an agent's) with
   `conversation: true` is a **Connector**. Without the key, nothing changes.
   Agents get it as today, unless `agents: false` keeps it out of their runs
   (Q1).
2. A Conversation turn gets the factory's Connectors, with their secrets and
   their egress hosts, in its sandbox. A turn never runs a Connector on the
   host: a factory whose Foreman has no sandbox gets none, and the
   Definition page says why.
3. **Only read tools reach the model.** A Connector's tools pass through
   Nakara's gate (Technical design). The gate offers a tool only when both
   are true:
   - the server's own `tools/list` annotates it `readOnlyHint: true`;
   - it is in the Connector's `tools` list, which is required as for the
     Foreman.

   A tool with no annotation, or `readOnlyHint: false`, is not offered, even
   when listed (Q2). `writesLike` names are refused at load as today.
4. A Connector's reach shows in the approval as its own lines:
   - `conversation · <server> · tool T`
   - `conversation · <server> · url U`
   - `conversation · egress H`

   Marking a server `conversation: true` therefore waits for approval, even
   when agents already had it.
5. The answer's chips read `Sentry · search_issues ×2`. The Connector's name
   comes first, and the built-in `nakara` tools keep their short name.
6. A Connector that fails to start, or whose `tools/list` fails, is left out
   of the turn. The turn goes on, and the answer's meta and the factory's
   Activity say which one failed and why (secret missing, host refused,
   start error). A missing secret no longer fails the turn.

### Technical design

- **Schema.** `mcpServer` gains `conversation?: boolean` and `agents?:
  boolean` (default true), plus `egress?: string[]` for a command server
  that calls out. `reachOf` adds the `conversation · …` lines. Validation:
  - a `conversation` server must list `tools`;
  - its url host or `egress` hosts are allowed for the Conversation (Q3);
  - only factory-level servers may set the keys.
- **The gate.** `src/mcp/readOnlyGate.ts` is a stdio MCP server that runs
  inside the turn's container, as `nakara` does. For each Connector it starts
  the real server (stdio, or HTTP through the egress proxy) and calls
  `tools/list`. It then offers back only the tools that pass rule 3, under
  the same names, and forwards each call unchanged. Pinning `readOnlyHint` at
  the gate holds even when the model asks for another name: it is never
  listed, so `--strict-mcp-config` plus the allowlist refuse it.
  - The claude/qwen config names the gate once per Connector
    (`mcp__<connector>__<tool>`) and adds those tools to `allowedTools`.
  - For pi, the same tools go through `NAKARA_PI_RULES`.
- **Secrets.** `pickSecrets` reads only the Connectors' secrets, and
  `log.addSecret` redacts them. The gate gets them in its env file (mode
  600, in `turnDir`, deleted after the turn).
- **Egress.** The turn's network is the Foreman runner's allow list plus the
  Connectors' hosts (`ensureEgress` already keys networks by list), so
  agents do not gain those hosts.
- **Chips.** `toolLabel(name, connectors)` maps `mcp__<server>__<tool>` to
  `<Connector title> · <tool>`. The title is the catalog name, or the
  server's key.
- **ADR 0007** gains an amendment: a Conversation may read through
  Connectors the Operator approved, gated to `readOnlyHint` tools.

## Slice 2: the Connectors tab

### Behavior

1. A **Connectors** tab sits between Automations and Definition, with a count.
   It lists the factory's Connectors (name, scope, tools, secret names, hosts,
   status) and the factory's other MCP servers, so either can be offered to
   the Conversation.
   - Status is one of: approved, waiting for approval, secret missing,
     unavailable.
2. **Add from the catalog**: a card per entry (Q4). It shows what it reads,
   the secret it needs (by name, with where to get it), the hosts it reaches
   and its read tools, pre-ticked. Saving writes the server into
   `factory.yaml`.
3. **Custom**: name, command and args or URL, headers or env with
   `{{SECRET}}` references, hosts, tools, and scope (Conversation, Work Item
   agents, or both).
4. Each Connector shows **Scope** (Conversation / Work Item agents / both)
   and its tools as checkboxes. Saving rewrites its entry. **Remove** takes
   it out of `factory.yaml`.
5. A change that widens reach shows the Definition page's approval banner in
   the tab, with Approve and Reject. A narrowing change applies at once.
6. Secret values are never asked for or shown. The tab says which names are
   missing from the secrets file and where the file is
   (`NAKARA_SECRETS_FILE`) (Q5).
7. A `repo`-mode factory (Definition in its repository): the tab is read
   only and shows the YAML to add.

### Technical design

- `write.ts`: `writeConnector(def, name, server)` and `removeConnector`.
  They write only `factory.yaml`'s `mcpServers.<name>` (and add the secret
  names to `secrets`). Comments and order are kept as `writeFactoryFile`
  does. Each write is committed in history as other Definition writes, then
  reloaded.
- `src/definition/connectors.ts`: the catalog, as data:
  - id, title, what it reads, server template, secret names, hosts,
    `tools`, and a docs URL;
  - each entry pins its version or image digest.
- `GET /api/connectors?factory=`, `PUT /api/connectors/:name`,
  `DELETE /api/connectors/:name`, `GET /api/connectors/catalog`. The DTO
  carries no args, query strings or header values (as `mcpServer()` in
  `definition.ts`).
- `web/routes/f.$slug.connectors.tsx`, plus a tab in `ChannelHeader`.

## Slice 3: Home connectors

1. `/home/connectors` lists every factory's Connectors by catalog entry:
   "Sentry: harbor, default".
2. Adding from Home picks the factories. It writes each factory's
   `factory.yaml`, and each waits for its own approval.
3. The Home sidebar links it.

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Where a Connector lives | (a) A key on a factory MCP server. (b) A new `connectors:` section. | (a) | One declaration, one approval, one secret list; agents and the Conversation can share a server, which is the issue's scope. |
| How read-only is held | (a) The `tools` allowlist only. (b) A gate that also requires `readOnlyHint`. | (b) | The issue asks for `readOnlyHint`; a gate checks the server's own word every turn, so a server that turns a tool into a write after an upgrade loses it. |
| Where the gate runs | Inside the turn's sandbox, or in Nakara. | Sandbox | A Connector's content is untrusted (prompt injection); ADR 0003. |
| GitHub's server | stdio `github-mcp-server --read-only` pinned, or its HTTP transport. | stdio, pinned | The issue warns about the HTTP transport's read-only and lockdown bugs. |

## Assumptions

- **A1.** Connectors come from servers Nakara runs or reaches with an API key
  or token in a header or env. OAuth sign-in flows (Notion's and Linear's
  hosted servers) are out of scope; where a vendor needs OAuth, the catalog
  uses its token-based server (Q4).
- **A2.** The Foreman's runner image must have the runtime a command
  Connector needs (node for `npx`, or a binary). The catalog prefers url
  servers and says when an image needs a runtime.
- **A3.** codex as a Foreman takes no Connectors, as it takes no MCP today.
- **A4.** Connectors do not reach Slack or Telegram answers' text. Chips stay
  in the web UI.

## Open questions

- **Q1. Scope default.** When `conversation: true` is set, do agents keep the
  server? Proposed: yes; `agents: false` keeps it out of agent runs.
- **Q2. Tools with no `readOnlyHint`.** Proposed: not offered. Many servers
  do not annotate, so the tab shows such tools as "not marked read-only by
  its server" and cannot tick them. Alternative: the Operator may tick one,
  and it is marked "(Operator says read-only)" in the approval.
- **Q3. Hosts.** Proposed: a Connector's hosts are added to the
  Conversation's egress only, not the runner's (agents keep their list).
  Alternative: add them to the runner, for agents too.
- **Q4. Catalog for slice 2.** Proposed:
  - GitHub (`github-mcp-server` stdio, read-only, lockdown, pinned image);
  - Sentry (`mcp.sentry.dev`, token);
  - Linear (`mcp.linear.app`, API key);
  - Notion (`@notionhq/notion-mcp-server`, integration token);
  - Postgres read replica;
  - Grafana (`mcp-grafana`, service account token);
  - web search (Brave Search, API key);
  - library docs (Context7).

  Each entry is pinned. Alternative: start with GitHub, Sentry and Linear,
  and add the rest later.
- **Q5. Secret values.** Proposed: not entered in Nakara. The Operator adds
  them to the secrets file, and the tab shows what is missing. Alternative: a
  write-only field that appends to the secrets file.

## Out of scope

- Write tools in a Conversation (ADR 0007).
- OAuth connectors; a hosted Connector marketplace.
- Connectors in Slack or Telegram text; Connectors for Automations (they
  keep their own `mcpServers`).

## Validation criteria

### Slice 1
- A factory server with `conversation: true` and `tools: [search_issues,
  update_issue]`:
  - the turn offers `search_issues` (annotated read-only) and not
    `update_issue` (`readOnlyHint: false`);
  - a call to `mcp__sentry__update_issue` is refused;
  - adding `conversation: true` waits for approval.
- A missing secret or a refused host leaves that Connector out. The turn
  answers, and its meta names the failure.
- Chips read `Sentry · search_issues`.
- Without `conversation: true`, turns are as before.

### Slice 2
- Adding Sentry from the catalog writes `factory.yaml`, holds the reload, and
  shows Approve in the tab. Approving gives the next turn its tools.
- No response carries a secret value, an arg or a header value.
- A `repo`-mode factory cannot write.

### Slice 3
- Adding from Home to two factories writes both, each waiting for its own
  approval.
