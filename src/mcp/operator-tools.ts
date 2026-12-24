// The tools Nakara serves the Operator's own MCP clients on /mcp (#242):
// Claude Code, Cursor, Claude Desktop, Codex. Unlike the stdio servers
// beside it, which run in a Run's sandbox, this one runs in Nakara and
// answers from the read models the web UI uses. Each answer is Markdown for
// the model, plus the same data as structured content.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AccessScope } from "../db/access-tokens.ts";
import { dailySpend } from "../orchestrator/daily-budget.ts";
import { answerCommand } from "../web/commands.ts";
import { readConversation } from "../web/conversations.ts";
import { readFactories } from "../web/factories.ts";
import { readInbox } from "../web/inbox.ts";
import { type ConversationEntryDto, readItem } from "../web/item-detail.ts";
import {
  type ActionContext,
  type ActionRegistry,
  registerOperatorActions,
} from "./operator-actions.ts";

/** What a client on /mcp may reach: its token's scope and factories. */
export interface OperatorAccess {
  scope: AccessScope;
  /** Factory ids it reaches; null for every factory and Home. */
  factories: ReadonlySet<number> | null;
}

export type OperatorRegistry = ActionRegistry;

/** What actions need beyond the access: who they are recorded as, and the ask limit. */
export interface OperatorOptions {
  /** The token's name, shown as "via …" on what an action records. */
  via?: string;
  /** Seconds before another ask_foreman may start; 0 when it may now. */
  askWait?: () => number;
  fetchIssue?: ActionContext["fetchIssue"];
  pollMs?: number;
  now?: () => Date;
}

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const PAGE = 50;
const CLOSED = new Set(["complete", "cancelled"]);

const text = (markdown: string, data?: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: markdown }],
  ...(data ? { structuredContent: data } : {}),
});

const notFound = (what: string) => ({
  content: [{ type: "text" as const, text: `${what} not found.` }],
  isError: true,
});

const firstLine = (s: string | null, max = 200) => {
  const line = (s ?? "").split("\n").find((l) => l.trim()) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const usd = (n: number) => `$${n.toFixed(2)}`;

/** One conversation entry of a Work Item as a Markdown line. */
function entryLine(e: ConversationEntryDto): string {
  const at = e.at.slice(0, 16).replace("T", " ");
  switch (e.kind) {
    case "message":
      return `- ${at} **${e.name}**: ${firstLine(e.body, 400)}`;
    case "run":
      return `- ${at} run **${e.title}** ${e.status}${e.report ? `: ${firstLine(e.report, 400)}` : ""}`;
    case "approval":
      return `- ${at} ${e.approval} ${e.status}${e.answer ? `: ${firstLine(e.answer)}` : ""}`;
    case "resolved":
      return `- ${at} resolved ${e.ask}`;
  }
}

/**
 * The MCP server for one request on /mcp, built for its access, so a tool
 * outside the token's scope is never listed and a factory outside its list
 * is never named.
 */
export function operatorServer(
  registry: OperatorRegistry,
  access: OperatorAccess,
  options: OperatorOptions = {},
): McpServer {
  const now = options.now ?? (() => new Date());
  const { store, config } = registry;
  const server = new McpServer(
    { name: "nakara", version: "0.1.0" },
    {
      instructions:
        "Nakara is a self-hosted software factory: Work Items come in and leave as reviewed draft pull requests a human merges. Each Factory has a Foreman. Use inbox first to see what needs the Operator.",
    },
  );
  const base = config.publicUrl ? config.publicUrl.replace(/\/$/, "") : null;
  const link = (path: string) => (base ? `${base}${path}` : null);
  const sees = (factoryId: number | null) =>
    access.factories === null ||
    (factoryId !== null && access.factories.has(factoryId));
  const factoryIds = () =>
    store.repos.factories
      .factories()
      .filter((f) => sees(f.id))
      .map((f) => f.id);
  /** A slug the token sees, as its id; undefined for any other. */
  const factoryOf = (slug: string) => {
    const f = store.repos.factories.factory(slug);
    return f && sees(f.id) ? f : undefined;
  };
  /** answerCommand per factory the token sees: one call for every factory. */
  const perFactory = (name: "inbox" | "prs" | "report", slug?: string) => {
    const scope = { now: now() };
    if (slug !== undefined) {
      const f = factoryOf(slug);
      if (!f) return null;
      return answerCommand(
        registry,
        { name, arg: "" },
        { ...scope, factoryId: f.id },
      );
    }
    if (access.factories === null)
      return answerCommand(registry, { name, arg: "" }, scope);
    return factoryIds()
      .map((id) => {
        const f = store.repos.factories.factoryById(id);
        return `### ${f?.name ?? id}\n${answerCommand(registry, { name, arg: "" }, { ...scope, factoryId: id })}`;
      })
      .join("\n\n");
  };
  const slugArg = z
    .string()
    .optional()
    .describe("A factory's slug; omitted, every factory the token reaches.");

  server.registerTool(
    "list_factories",
    {
      title: "List factories",
      description:
        "The factories this token reaches: slug, name, whether paused, open Work Items, how many need the Operator, and today's spend against the Daily Budget.",
      inputSchema: {},
      annotations: READ,
    },
    async () => {
      const at = now();
      const factories = readFactories(store.repos)
        .map((f) => ({ f, record: store.repos.factories.factory(f.slug) }))
        .filter(({ record }) => record && sees(record.id))
        .map(({ f, record }) => {
          const id = record?.id as number;
          const { capUsd, spentUsd } = dailySpend(store, id, at);
          return {
            slug: f.slug,
            name: f.name,
            paused: f.paused,
            open: store.items({ open: true, factoryId: id }).length,
            needsYou: readInbox(store, { factoryId: id }, at).entries.length,
            spentTodayUsd: spentUsd,
            dailyBudgetUsd: capUsd,
            url: link(`/f/${f.slug}/threads`),
          };
        });
      const lines = factories.map(
        (f) =>
          `- **${f.name}** (\`${f.slug}\`)${f.paused ? " · paused" : ""} · ${f.open} open · ${f.needsYou} need you · ${usd(f.spentTodayUsd)} today${f.dailyBudgetUsd === null ? "" : ` of ${usd(f.dailyBudgetUsd)}`}`,
      );
      return text(
        lines.length
          ? lines.join("\n")
          : "No factory is reachable with this token.",
        { factories },
      );
    },
  );

  server.registerTool(
    "factory_status",
    {
      title: "Factory status",
      description:
        "One factory: open Work Items by stage, agents at work, and today's spend against its Daily Budget.",
      inputSchema: { factory: z.string().describe("The factory's slug.") },
      annotations: READ,
    },
    async ({ factory }) => {
      const f = factoryOf(factory);
      if (!f) return notFound(`Factory ${factory}`);
      const at = now();
      const open = store.items({ open: true, factoryId: f.id });
      const byStage: Record<string, number> = {};
      for (const i of open) byStage[i.stage] = (byStage[i.stage] ?? 0) + 1;
      const running = store.repos.runs
        .runningRuns()
        .filter((r) => open.some((i) => i.id === r.item_id))
        .map((r) => ({ agent: r.agent, item: r.item_id }));
      const { capUsd, spentUsd } = dailySpend(store, f.id, at);
      const data = {
        slug: f.slug,
        name: f.name,
        open: open.length,
        byStage,
        running,
        spentTodayUsd: spentUsd,
        dailyBudgetUsd: capUsd,
        url: link(`/f/${f.slug}/activity`),
      };
      return text(
        [
          `**${f.name}** · ${open.length} open · ${usd(spentUsd)} today${capUsd === null ? "" : ` of ${usd(capUsd)}`}`,
          ...Object.entries(byStage).map(([stage, n]) => `- ${stage}: ${n}`),
          running.length
            ? `Running: ${running.map((r) => `${r.agent} on #${r.item}`).join(", ")}`
            : "Nothing running.",
        ].join("\n"),
        data,
      );
    },
  );

  server.registerTool(
    "inbox",
    {
      title: "Inbox",
      description:
        "What needs the Operator: specs to approve, questions, pull requests to hand off, paused Work Items.",
      inputSchema: { factory: slugArg },
      annotations: READ,
    },
    async ({ factory }) => {
      const answer = perFactory("inbox", factory);
      return answer === null ? notFound(`Factory ${factory}`) : text(answer);
    },
  );

  server.registerTool(
    "list_work_items",
    {
      title: "List Work Items",
      description:
        "Work Items, newest activity first, a page at a time. Filter by factory, stage, open only, or words in the title.",
      inputSchema: {
        factory: slugArg,
        open: z
          .boolean()
          .optional()
          .describe("Only items not complete or cancelled."),
        stage: z
          .enum([
            "intake",
            "triage",
            "planning",
            "building",
            "reviewing",
            "handoff",
            "complete",
            "cancelled",
          ])
          .optional(),
        query: z
          .string()
          .optional()
          .describe("Words that must all be in the title."),
        cursor: z
          .string()
          .optional()
          .describe("The nextCursor of the page before."),
      },
      annotations: READ,
    },
    async ({ factory, open, stage, query, cursor }) => {
      let ids: number[] | undefined;
      if (factory !== undefined) {
        const f = factoryOf(factory);
        if (!f) return notFound(`Factory ${factory}`);
        ids = [f.id];
      }
      const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const all = store
        .items({ open: open ?? false })
        .filter(
          (i) =>
            sees(i.factory_id) &&
            (!ids || ids.includes(i.factory_id)) &&
            (!stage || i.stage === stage) &&
            words.every((w) => i.title.toLowerCase().includes(w)),
        );
      const from = Math.max(0, Number(cursor ?? 0) || 0);
      const page = all.slice(from, from + PAGE);
      const slugs = new Map(
        store.repos.factories.factories().map((f) => [f.id, f.slug]),
      );
      const items = page.map((i) => ({
        id: i.id,
        factory: slugs.get(i.factory_id) ?? "",
        title: i.title,
        stage: i.stage,
        status: i.status,
        costUsd: i.cost_usd,
        prUrl: i.pr_url,
        updatedAt: i.updated_at,
        url: link(`/items/${i.id}`),
      }));
      const nextCursor = from + PAGE < all.length ? String(from + PAGE) : null;
      return text(
        [
          ...(items.length ? [] : ["No Work Item matches."]),
          ...items.map(
            (i) =>
              `- #${i.id} ${i.title} · ${i.factory} · ${i.stage}${CLOSED.has(i.stage) ? "" : ` · ${i.status}`}${i.prUrl ? ` · ${i.prUrl}` : ""}`,
          ),
          ...(nextCursor ? [`\nMore: cursor ${nextCursor}`] : []),
        ].join("\n"),
        { items, nextCursor },
      );
    },
  );

  server.registerTool(
    "get_work_item",
    {
      title: "Get a Work Item",
      description:
        "One Work Item: its state, facts, request, what waits on the Operator, and its conversation (messages and run summaries, never whole logs).",
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => {
      const item = store.item(id);
      if (!item || !sees(item.factory_id)) return notFound(`Work Item #${id}`);
      const detail = readItem(store, id);
      if (!detail) return notFound(`Work Item #${id}`);
      const status = answerCommand(
        registry,
        { name: "status", arg: `#${id}` },
        { now: now() },
      );
      const entries = detail.conversation.slice(-30);
      const markdown = [
        status,
        "",
        "**Request**",
        detail.request.length > 2000
          ? `${detail.request.slice(0, 2000)}…`
          : detail.request,
        "",
        `**Conversation** (${entries.length} of ${detail.conversation.length}, newest last)`,
        ...entries.map(entryLine),
      ].join("\n");
      return text(markdown, {
        item: { ...detail, url: link(`/items/${id}`) },
      });
    },
  );

  server.registerTool(
    "list_pull_requests",
    {
      title: "Open pull requests",
      description:
        "Open pull requests in the factories' repositories, with CI checks and review state, and the Work Item each belongs to.",
      inputSchema: { factory: slugArg },
      annotations: READ,
    },
    async ({ factory }) => {
      const answer = perFactory("prs", factory);
      return answer === null ? notFound(`Factory ${factory}`) : text(answer);
    },
  );

  server.registerTool(
    "search_conversations",
    {
      title: "Search Conversations",
      description:
        "Conversations with a factory's Foreman whose title has these words, newest first.",
      inputSchema: {
        query: z.string().min(2),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: READ,
    },
    async ({ query, limit }) => {
      const slugs = new Map(
        store.repos.factories.factories().map((f) => [f.id, f.slug]),
      );
      const conversations = store.repos.conversations
        .search(query, 50)
        .filter((c) => sees(c.factory_id))
        .slice(0, limit ?? 20)
        .map((c) => ({
          id: c.id,
          factory:
            c.factory_id === null ? null : (slugs.get(c.factory_id) ?? null),
          title: c.title,
          updatedAt: c.updated_at,
          archived: c.archived_at !== null,
          url: link(
            c.factory_id === null
              ? `/home?conversation=${c.id}`
              : `/f/${slugs.get(c.factory_id)}/threads?conversation=${c.id}`,
          ),
        }));
      return text(
        conversations.length
          ? conversations
              .map(
                (c) =>
                  `- c#${c.id} ${c.title} · ${c.factory ?? "Home"} · ${c.updatedAt.slice(0, 10)}${c.archived ? " · archived" : ""}`,
              )
              .join("\n")
          : "No Conversation matches.",
        { conversations },
      );
    },
  );

  server.registerTool(
    "get_conversation",
    {
      title: "Get a Conversation",
      description:
        "One Conversation's messages in order, the Operator's and the Foremen's, with the newest answer complete.",
      inputSchema: { id: z.number().int().positive() },
      annotations: READ,
    },
    async ({ id }) => {
      const conversation = store.repos.conversations.conversation(id);
      if (!conversation || !sees(conversation.factory_id))
        return notFound(`Conversation c#${id}`);
      const detail = readConversation(store, id, () => []);
      if (!detail) return notFound(`Conversation c#${id}`);
      const messages = detail.messages.slice(-40);
      const last = messages.length - 1;
      const markdown = [
        `**c#${id} ${detail.conversation.title}**`,
        ...messages.map((m, index) => {
          const who =
            m.author === "operator"
              ? "You"
              : `${m.factory ?? "Foreman"} Foreman`;
          const body = index === last ? m.body : firstLine(m.body, 600);
          return `\n**${who}** (${m.createdAt.slice(0, 16).replace("T", " ")}):\n${body}`;
        }),
      ].join("\n");
      return text(markdown, { conversation: detail.conversation, messages });
    },
  );

  server.registerTool(
    "report",
    {
      title: "Report",
      description:
        "Today's numbers: merged, waiting on the Operator, running, and spend against the Daily Budget.",
      inputSchema: { factory: slugArg },
      annotations: READ,
    },
    async ({ factory }) => {
      const answer = perFactory("report", factory);
      return answer === null ? notFound(`Factory ${factory}`) : text(answer);
    },
  );

  if (access.scope === "act")
    registerOperatorActions(server, registry, {
      sees,
      via: options.via ?? "MCP",
      askWait: options.askWait ?? (() => 0),
      link,
      fetchIssue: options.fetchIssue,
      pollMs: options.pollMs,
    });

  return server;
}
