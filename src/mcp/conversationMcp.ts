// Stdio MCP server that Claude Code spawns for one Conversation Turn (ADR
// 0007). It is read-only by reach: it answers from the turn's snapshot, and
// its two other tools, offer_work_item and offer_actions, only leave an offer
// in a file for the Operator to take up (#145), so no write can be made
// through it.
import { readFileSync, writeFileSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { MAX_OFFERED, offerWaits } from "../domain/offer-links.ts";
import {
  type IndexedConversation,
  searchConversations,
} from "./conversation-search.ts";
import {
  ACTIONS_MAX,
  type OfferedAction,
  OfferedActions,
} from "./offered-actions.ts";
import type { ConversationSnapshot, WorkItemOffer } from "./types.ts";

const statePath = process.env.NAKARA_STATE;
/** Where an offer is left for the runner; set by it for each turn. */
const offerPath = process.env.NAKARA_OFFER;
/** Where offered actions are left, likewise. */
const actionsPath = process.env.NAKARA_ACTIONS;
if (!statePath) throw new Error("NAKARA_STATE is required");
const snapshot = JSON.parse(
  readFileSync(statePath, "utf8"),
) as ConversationSnapshot;

/** Earlier Conversations this turn may read (#184); none when the runner wrote no index. */
const conversationsPath = process.env.NAKARA_CONVERSATIONS;
const conversations: IndexedConversation[] = conversationsPath
  ? (JSON.parse(
      readFileSync(conversationsPath, "utf8"),
    ) as IndexedConversation[])
  : [];

const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const server = new McpServer({ name: "nakara", version: "0.1.0" });

server.registerTool(
  "factory_status",
  {
    description:
      "The factory's name, today's spend against its Daily Budget (UTC day), how many Work Items are open by stage, and its agents.",
    inputSchema: {},
  },
  async () => {
    const open = snapshot.items.filter(
      (i) => i.stage !== "complete" && i.stage !== "cancelled",
    );
    const byStage: Record<string, number> = {};
    for (const i of open) byStage[i.stage] = (byStage[i.stage] ?? 0) + 1;
    return json({
      factory: snapshot.factory,
      dailyBudget: snapshot.dailyBudget,
      open: { total: open.length, byStage },
      agents: snapshot.agents,
    });
  },
);

server.registerTool(
  "needs_attention",
  {
    description:
      'What a lead looks at first: open Work Items that wait on the Operator (a Spec to approve, a question), whose latest run failed, that are paused, or that spent 80% or more of their budget, each with why. Start here for "what should I do", "what is stuck" or any plan for the day; read open pull requests with list_pull_requests too.',
    inputSchema: {},
  },
  async () => {
    const items = snapshot.items.flatMap((i) => {
      if (i.stage === "complete" || i.stage === "cancelled") return [];
      const why = [
        ...(i.waitsOnOperator
          ? [
              i.waitsOnOperator.kind === "spec"
                ? "a Spec waits for the Operator's approval"
                : "a question waits for the Operator's answer",
            ]
          : []),
        ...(i.failedRun ? [`the last ${i.failedRun.agent} run failed`] : []),
        ...(i.status === "paused" ? ["it is paused"] : []),
        ...(i.budgetUsd > 0 && i.costUsd >= i.budgetUsd * 0.8
          ? [
              `it spent $${i.costUsd.toFixed(2)} of its $${i.budgetUsd.toFixed(2)} budget`,
            ]
          : []),
      ];
      if (!why.length) return [];
      const { request: _request, ...summary } = i;
      return [{ why, ...summary }];
    });
    return json({ dailyBudget: snapshot.dailyBudget, items });
  },
);

server.registerTool(
  "list_work_items",
  {
    description:
      "The factory's Work Items, newest activity first: open ones and the latest closed ones. Filter by stage, or open only.",
    inputSchema: {
      open: z.boolean().optional(),
      stage: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
  },
  async ({ open, stage, limit }) =>
    json(
      snapshot.items
        .filter(
          (i) =>
            (!open || (i.stage !== "complete" && i.stage !== "cancelled")) &&
            (!stage || i.stage === stage),
        )
        .slice(0, limit ?? 50)
        .map(({ request: _request, ...summary }) => summary),
    ),
);

server.registerTool(
  "get_work_item",
  {
    description:
      "One Work Item of the factory by its id, with the start of its request.",
    inputSchema: { id: z.number().int() },
  },
  async ({ id }) => {
    const item = snapshot.items.find((i) => i.id === id);
    return item
      ? json(item)
      : {
          content: [
            {
              type: "text" as const,
              text: `No Work Item #${id} among the factory's open and latest closed ones.`,
            },
          ],
          isError: true,
        };
  },
);

/** The GitHub tools' answer when the host did not read GitHub for this turn. */
const unread = {
  content: [
    {
      type: "text" as const,
      text: "Nakara has no GitHub read for this turn. Say so, and use `gh pr list` instead; never guess which pull requests are open.",
    },
  ],
  isError: true,
};

server.registerTool(
  "list_pull_requests",
  {
    description:
      "The open pull requests of the factory's repositories, as Nakara's GitHub poll last read them (`readAt`, the oldest read; it polls every minute): author, draft, checks (passing, failing, pending, none), review decision, who is asked to review, and the factory's Work Item it belongs to, if any. `unreadable` names the repositories whose last read failed, `truncated` those with more open PRs than one list holds: say so, and read those with `gh pr list` if you need them. Filter by one repository.",
    inputSchema: { repository: z.string().optional() },
  },
  async ({ repository }) => {
    const github = snapshot.github;
    if (!github) return unread;
    return json({
      readAt: github.readAt,
      // The model does not know the time: say how old the read is.
      readMinutesAgo:
        github.readAt === null
          ? null
          : Math.max(
              0,
              Math.round((Date.now() - Date.parse(github.readAt)) / 60_000),
            ),
      pullRequests: github.pullRequests.filter(
        (p) => !repository || p.repo === repository,
      ),
      unreadable: github.unreadable,
      truncated: github.truncated ?? [],
    });
  },
);

server.registerTool(
  "github_status",
  {
    description:
      "When Nakara last polled GitHub and the error of that poll, if any, and the repositories this turn could not read. Use it when GitHub answers look wrong or missing.",
    inputSchema: {},
  },
  async () => {
    const github = snapshot.github;
    if (!github) return unread;
    return json({ lastPoll: github.lastPoll, unreadable: github.unreadable });
  },
);

server.registerTool(
  "search_conversations",
  {
    description:
      'Earlier Conversations with the Operator: your memory (#184). Every word of `query` must occur in the title or the messages (case and accents ignored); title matches rank first, then the latest. Without a query, the latest ones. `after`/`before` (ISO date or time) bound the last activity, for "yesterday" or "last week". Each hit has its id, `c#<id>` reference, title, dates, Work Items made from it and the lines that matched; read one with get_conversation. This Conversation itself is never listed.',
    inputSchema: {
      query: z.string().max(200).optional(),
      after: z.string().max(40).optional(),
      before: z.string().max(40).optional(),
      archived: z
        .boolean()
        .optional()
        .describe(
          "Only archived ones (true) or only those in the feed (false).",
        ),
      limit: z.number().int().min(1).max(200).optional(),
    },
  },
  async (args) => {
    const hits = searchConversations(conversations, args);
    return json({
      searched: conversations.length,
      hits,
      ...(hits.length === 0 && {
        note: args.query
          ? "Nothing matched every word: try fewer or other words, another language, or a date range without a query."
          : "No earlier Conversation in this range.",
      }),
    });
  },
);

server.registerTool(
  "get_conversation",
  {
    description:
      "One earlier Conversation as a transcript, oldest first (its oldest messages may be left out when it is long), with its title, dates and the Work Items made from it. Take the id from search_conversations or a `c#<id>` the Operator wrote.",
    inputSchema: { id: z.number().int().positive() },
  },
  async ({ id }) => {
    const found = conversations.find((c) => c.id === id);
    if (!found)
      return {
        content: [
          {
            type: "text" as const,
            text: `There is no Conversation c#${id} you can read: it does not exist, it is this one, or it belongs to another factory.`,
          },
        ],
        isError: true,
      };
    return json({ ref: `c#${found.id}`, ...found });
  },
);

const entry = {
  title: z.string().min(1).max(200),
  factory: z.string().optional(),
  repository: z.string().optional(),
  summary: z.string().min(1).max(20_000),
  spec: z
    .boolean()
    .optional()
    .describe(
      "true when the scope is large (several parts, a design choice, or a change others depend on): the Work Item starts with a Spec.",
    ),
};
const linkedEntry = z.object({
  ...entry,
  waitsFor: z
    .array(z.number())
    .optional()
    .describe(
      "The entries this one waits for, by position in the offer: 1 is the first entry, 2 the first in `waiting`. Only earlier ones, each once. [] starts at once, together with the others that do. Left out: the entry just above it.",
    ),
});
type Entry = {
  title: string;
  factory?: string;
  repository?: string;
  summary: string;
  spec?: boolean;
  waitsFor?: number[];
};

/** Why an entry cannot be offered: an unknown factory, or a repository not its own. */
function refusal(e: Entry): string | null {
  const slug = e.factory ?? snapshot.factory.slug;
  const factories = snapshot.factories ?? [
    { slug: snapshot.factory.slug, repositories: snapshot.repositories },
  ];
  const factory = factories.find((f) => f.slug === slug);
  if (!factory)
    return `There is no factory ${slug}. Name one of: ${factories.map((f) => f.slug).join(", ")}, or leave factory out for this one.`;
  if (e.repository && !factory.repositories.includes(e.repository))
    return `${e.repository} is not a repository of ${slug === snapshot.factory.slug ? "this factory" : slug}. Name one of: ${factory.repositories.join(", ") || "(none)"}, or leave it out.`;
  return null;
}

const offered = (e: Entry) => ({
  title: e.title,
  // Named only when linked, as each item then says where it is made.
  ...(e.factory !== undefined && { factory: e.factory }),
  repository: e.repository ?? null,
  summary: e.summary,
  ...(e.spec !== undefined && { spec: e.spec }),
  ...(e.waitsFor !== undefined && { waitsFor: e.waitsFor }),
});

server.registerTool(
  "offer_work_item",
  {
    description:
      "Offer to make the Conversation a Work Item: the Operator sees a Make it a Work Item button on your answer and decides. It creates nothing. Give a short title, optionally one of the factory's repositories, and a summary of what was agreed, as the Work Item's request. Work across repositories, or work too large for one Pull Request, is Linked Work Items: this one is entry 1 and the others go in `waiting`, up to 8 in all. Each says in `waitsFor` which earlier entries it waits for; it starts no run until the Pull Request of every one of those merges, and entries that wait for none start together. Leave a dependency out only when neither part needs the other's result and they do not change the same files, and say so in your answer. Any entry may name another factory by slug, with one of its repositories. A later offer in the same turn replaces this one.",
    inputSchema: {
      ...entry,
      waiting: z
        .array(linkedEntry)
        .max(MAX_OFFERED - 1)
        .optional(),
    },
  },
  async (input) => {
    const { waiting, ...first } = input;
    const entries: Entry[] = [first, ...(waiting ?? [])];
    for (const e of entries) {
      const reason = refusal(e);
      if (reason)
        return {
          content: [{ type: "text" as const, text: reason }],
          isError: true,
        };
    }
    const links = offerWaits(waiting ?? []);
    if (!links.ok)
      return {
        content: [
          { type: "text" as const, text: `Nothing offered. ${links.reason}` },
        ],
        isError: true,
      };
    const linked = Boolean(waiting?.length);
    // Linked items each name their factory, so the draft can say where.
    const own = (e: Entry): Entry =>
      linked ? { ...e, factory: e.factory ?? snapshot.factory.slug } : e;
    const offer: WorkItemOffer = {
      ...offered(own(first)),
      ...(linked && {
        waiting: (waiting ?? []).map((e) => offered(own(e))),
      }),
    };
    if (offerPath) writeFileSync(offerPath, JSON.stringify(offer));
    return {
      content: [
        {
          type: "text" as const,
          text: linked
            ? `Offered ${entries.length} linked Work Items: your answer shows Make them Work Items. Nothing is created until the Operator does so.`
            : "Offered: your answer shows Make it a Work Item. Nothing is created until the Operator does so.",
        },
      ],
    };
  },
);

/** Why an action cannot be offered, or null. The host checks again, from the database. */
function actionRefusal(action: OfferedAction): string | null {
  if ("conversations" in action) {
    const archived = action.kind === "delete_conversations";
    for (const id of action.conversations) {
      const c = conversations.find((c) => c.id === id);
      if (!c || c.factory !== snapshot.factory.slug)
        return `c#${id} is not another Conversation of this factory that you can read.`;
      if (c.archived !== archived)
        return archived
          ? `c#${id} is not archived. Only an archived Conversation can be deleted: offer to archive it instead.`
          : `c#${id} is already archived.`;
    }
    return null;
  }
  const item = snapshot.items.find((i) => i.id === action.workItem);
  if (!item) return `There is no Work Item #${action.workItem} you can act on.`;
  if (item.stage === "complete" || item.stage === "cancelled")
    return `Work Item #${item.id} is closed.`;
  if (action.kind === "retry" && !item.failedRun)
    return `The latest run of #${item.id} did not fail: there is nothing to retry.`;
  return null;
}

server.registerTool(
  "offer_actions",
  {
    description: `Offer to act on what exists, 1 to ${ACTIONS_MAX} actions, best first: the Operator sees each as a button on your answer, with exactly what it touches, and decides. It does nothing by itself. Kinds: archive_conversations (reversible), delete_conversations (archived ones only, permanent), message_work_item (sends your text to the item's Foreman as the Operator's message), retry (its failed run), raise_budget (an item stopped by its budget), stop (its running runs), cancel (closes it unmerged). Read what an action names before you offer it. New work is offer_work_item, not this. A later call in the same turn replaces this one.`,
    inputSchema: { actions: OfferedActions },
  },
  async ({ actions }) => {
    for (const action of actions) {
      const reason = actionRefusal(action);
      if (reason)
        return {
          content: [
            { type: "text" as const, text: `Nothing offered. ${reason}` },
          ],
          isError: true,
        };
    }
    if (actionsPath) writeFileSync(actionsPath, JSON.stringify(actions));
    return {
      content: [
        {
          type: "text" as const,
          text: `Offered ${actions.length} action${actions.length === 1 ? "" : "s"}: your answer shows a button for each. Nothing is done until the Operator presses it, so do not say it is done.`,
        },
      ],
    };
  },
);

await server.connect(new StdioServerTransport());
