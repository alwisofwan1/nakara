// The Operator's actions on /mcp (#242, slice 2), for a token with `act`
// scope. Each goes through the path the web UI and the bot commands take, so
// Policy, the Budget, Spec approval and the human merge hold; each is
// recorded where the web UI's would be, with the token named ("via …").
// Merging is not offered (Q3): a human merges.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { ConversationMessage } from "../db/conversations.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { makeConversationWorkItems } from "../web/conversation-work.ts";
import {
  createNewWork,
  type FetchIssue,
  fetchGithubIssue,
  readNewWorkOptions,
} from "../web/newWork.ts";
import type { WorkItemOffer } from "./types.ts";

export type ActionRegistry = Pick<
  FactoryRegistry,
  | "store"
  | "config"
  | "factories"
  | "default"
  | "get"
  | "forItem"
  | "byFactoryId"
  | "conversations"
  | "conversationHolds"
>;

export interface ActionContext {
  /** Whether the token reaches a factory (null: Home). */
  sees: (factoryId: number | null) => boolean;
  /** The name actions are recorded under: the token's, or "MCP". */
  via: string;
  /** Seconds before another ask_foreman may start; 0 when it may now (Q5). */
  askWait: () => number;
  link: (path: string) => string | null;
  fetchIssue?: FetchIssue;
  /** How long ask_foreman polls between looks, in ms. */
  pollMs?: number;
}

/** The longest ask_foreman waits for an answer, in seconds. */
export const ASK_WAIT_MAX = 120;

const ACT = { readOnlyHint: false, openWorldHint: false } as const;

const done = (markdown: string, data?: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: markdown }],
  ...(data ? { structuredContent: data } : {}),
});
const refused = (reason: string) => ({
  content: [{ type: "text" as const, text: `Not done: ${reason}` }],
  isError: true,
});
const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function registerOperatorActions(
  server: McpServer,
  registry: ActionRegistry,
  ctx: ActionContext,
): void {
  const { store } = registry;
  const meta = { via: ctx.via };
  const factoryOf = (slug: string) => {
    const f = store.repos.factories.factory(slug);
    return f && ctx.sees(f.id) ? f : undefined;
  };
  /** The Work Item if the token sees it, or why not. */
  const itemOf = (id: number) => {
    const item = store.item(id);
    return item && ctx.sees(item.factory_id) ? item : undefined;
  };
  const owner = (id: number) => registry.forItem(id) ?? registry.default;
  const itemId = {
    id: z.number().int().positive().describe("The Work Item's id."),
  };

  // ---------- Conversations ----------

  server.registerTool(
    "ask_foreman",
    {
      title: "Ask a Foreman",
      description:
        "Ask a factory's Foreman, read-only: it answers from the factory's state, its repositories and its Connectors, and may offer a Work Item. Starts a Conversation, or continues one given its id. Waits up to `wait` seconds for the answer; if it is still answering, returns status `answering`: read it later with get_conversation.",
      inputSchema: {
        message: z.string().trim().min(1).max(20_000),
        factory: z
          .string()
          .optional()
          .describe("The factory whose Foreman answers; needed to start one."),
        conversation: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("A Conversation to continue."),
        wait: z
          .number()
          .int()
          .min(0)
          .max(ASK_WAIT_MAX)
          .optional()
          .describe("Seconds to wait for the answer; default 60."),
      },
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ message, factory, conversation, wait }) => {
      let conversationId: number;
      let askedId: number;
      if (conversation !== undefined) {
        const found = store.repos.conversations.conversation(conversation);
        if (!found || !ctx.sees(found.factory_id))
          return refused(`Conversation c#${conversation} not found.`);
        const limit = ctx.askWait();
        if (limit)
          return refused(`At most 2 asks a minute: retry in ${limit} s.`);
        const asked = registry.conversations.reply(
          conversation,
          message,
          undefined,
          [],
          meta,
        );
        if (!asked) return refused(`Conversation c#${conversation} not found.`);
        conversationId = conversation;
        askedId = asked.message.id;
      } else {
        if (!factory)
          return refused("Name the factory, or a Conversation to continue.");
        const f = factoryOf(factory);
        if (!f) return refused(`Factory ${factory} not found.`);
        const limit = ctx.askWait();
        if (limit)
          return refused(`At most 2 asks a minute: retry in ${limit} s.`);
        const started = registry.conversations.start(
          f.id,
          message,
          undefined,
          [],
          meta,
        );
        conversationId = started.conversation.id;
        askedId = started.message.id;
      }
      const deadline = Date.now() + (wait ?? 60) * 1000;
      const answering = () =>
        store.repos.runs
          .conversationTurns(conversationId)
          .some((t) => t.status === "queued" || t.status === "running");
      while (answering() && Date.now() < deadline)
        await sleep(ctx.pollMs ?? 500);
      const replies = store.repos.conversations
        .messages(conversationId, askedId)
        .filter((m: ConversationMessage) => m.author !== "operator");
      const target = store.repos.conversations.conversation(conversationId);
      const title = target?.title ?? "";
      const slug =
        target?.factory_id == null
          ? undefined
          : store.repos.factories.factoryById(target.factory_id)?.slug;
      const url = ctx.link(
        slug
          ? `/f/${slug}/threads?conversation=${conversationId}`
          : `/home?conversation=${conversationId}`,
      );
      const status = answering() ? "answering" : "answered";
      const offer = replies
        .map((m) =>
          m.meta
            ? (JSON.parse(m.meta) as { offer?: WorkItemOffer }).offer
            : undefined,
        )
        .find(Boolean);
      return done(
        [
          `**c#${conversationId} ${title}**${url ? ` · ${url}` : ""}`,
          ...(status === "answering"
            ? ["The Foreman is still answering: read it with get_conversation."]
            : []),
          ...replies.map((m) => `\n${m.body}`),
          ...(offer
            ? [
                `\nThe Foreman offers a Work Item: “${offer.title}”. Make it with work_item_from_conversation.`,
              ]
            : []),
        ].join("\n"),
        {
          conversation: conversationId,
          status,
          answers: replies.map((m) => ({
            author: m.author,
            body: m.body,
            at: m.created_at,
          })),
          offer: offer ?? null,
          url,
        },
      );
    },
  );

  server.registerTool(
    "work_item_from_conversation",
    {
      title: "Make a Work Item from a Conversation",
      description:
        "Make the Work Item the Foreman offered in a Conversation, with the whole thread as its context. Title and request default to the newest offer's; give them to make one without an offer.",
      inputSchema: {
        conversation: z.number().int().positive(),
        title: z.string().trim().min(1).max(200).optional(),
        request: z.string().trim().min(1).optional(),
        repo: z.string().optional(),
        spec: z.boolean().optional(),
      },
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ conversation, title, request, repo, spec }) => {
      const found = store.repos.conversations.conversation(conversation);
      if (!found || !ctx.sees(found.factory_id))
        return refused(`Conversation c#${conversation} not found.`);
      const offer = store.repos.conversations
        .messages(conversation)
        .reverse()
        .map((m) =>
          m.meta
            ? (JSON.parse(m.meta) as { offer?: WorkItemOffer }).offer
            : undefined,
        )
        .find(Boolean);
      const draft = {
        title: title ?? offer?.title ?? "",
        request: request ?? offer?.summary ?? "",
        repo: repo ?? offer?.repository ?? null,
        spec: spec ?? offer?.spec ?? false,
        factory: offer?.factory,
        linked: [],
      };
      if (!draft.title || !draft.request)
        return refused(
          "No Work Item was offered here: give a title and a request, or ask the Foreman to offer one (/work).",
        );
      const made = await makeConversationWorkItems(
        registry,
        conversation,
        draft,
      );
      if (!made.ok) return refused(made.error.message);
      return done(`Made Work Item #${made.item.id} ${made.item.title}.`, {
        item: made.item,
        url: ctx.link(`/items/${made.item.id}`),
      });
    },
  );

  // ---------- Work Items ----------

  server.registerTool(
    "create_work_item",
    {
      title: "Create a Work Item",
      description:
        "Start a Work Item in a factory, as New work does: a title and a request, or a GitHub issue URL to import. It follows the factory's Policy, Budget and Spec rule, and ends as a draft pull request a human merges.",
      inputSchema: {
        factory: z.string().describe("The factory's slug."),
        title: z.string().trim().max(200).optional(),
        request: z.string().trim().optional(),
        issueUrl: z
          .string()
          .trim()
          .optional()
          .describe("A GitHub issue to import instead."),
        repo: z
          .string()
          .optional()
          .describe("One of the factory's repositories (owner/name)."),
        budgetUsd: z.number().positive().max(10_000).optional(),
        spec: z
          .boolean()
          .optional()
          .describe(
            "Ask for a Spec first; only a factory whose rule is 'when asked' takes it.",
          ),
      },
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ factory, title, request, issueUrl, repo, budgetUsd, spec }) => {
      const record = factoryOf(factory);
      const live = record && registry.byFactoryId(record.id);
      if (!record || !live) return refused(`Factory ${factory} not found.`);
      if (!issueUrl && !(title && request))
        return refused("Give a title and a request, or a GitHub issue URL.");
      const options = readNewWorkOptions(store, live.definition, record.id);
      const result = await createNewWork(
        live,
        {
          title: title ?? "",
          request: request ?? "",
          issueUrl: issueUrl ?? "",
          repo: repo ?? null,
          automation: options.defaults.automation,
          budgetUsd: budgetUsd ?? options.defaults.budgetUsd,
          requester: options.defaults.requester,
          spec: spec ?? false,
        },
        ctx.fetchIssue ?? fetchGithubIssue,
        undefined,
        { token: ctx.via },
      );
      if (!result.ok) return refused(result.error.message);
      const { item } = result;
      return done(`Made Work Item #${item.id} ${item.title} in ${factory}.`, {
        item: { id: item.id, title: item.title, factory },
        url: ctx.link(`/items/${item.id}`),
      });
    },
  );

  /** The item's pending approval of a kind, or why there is none. */
  const pending = (id: number, kind: "spec" | "question") =>
    store.approvals(id).find((a) => a.status === "pending" && a.kind === kind);

  server.registerTool(
    "approve_spec",
    {
      title: "Approve a Spec",
      description:
        "Approve the Spec that waits on the Operator in a Work Item; implementation may then start.",
      inputSchema: {
        ...itemId,
        comment: z.string().trim().max(5000).optional(),
      },
      annotations: { ...ACT, destructiveHint: false, idempotentHint: true },
    },
    async ({ id, comment }) => {
      if (!itemOf(id)) return refused(`Work Item #${id} not found.`);
      const spec = pending(id, "spec");
      if (!spec) return refused(`No spec waits on you in #${id}.`);
      try {
        owner(id).answerApproval(spec.id, {
          approved: true,
          answer: comment ?? "",
          via: ctx.via,
        });
      } catch (error) {
        return refused(reasonOf(error));
      }
      return done(`Approved the spec of #${id}.`, {
        item: id,
        url: ctx.link(`/items/${id}`),
      });
    },
  );

  server.registerTool(
    "request_changes",
    {
      title: "Request changes to a Spec",
      description:
        "Ask for changes to the Spec that waits in a Work Item; the spec agent revises it.",
      inputSchema: { ...itemId, changes: z.string().trim().min(1).max(5000) },
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ id, changes }) => {
      if (!itemOf(id)) return refused(`Work Item #${id} not found.`);
      const spec = pending(id, "spec");
      if (!spec) return refused(`No spec waits on you in #${id}.`);
      try {
        owner(id).answerApproval(spec.id, {
          approved: false,
          answer: changes,
          via: ctx.via,
        });
      } catch (error) {
        return refused(reasonOf(error));
      }
      return done(`Asked for changes to the spec of #${id}.`, { item: id });
    },
  );

  server.registerTool(
    "answer_question",
    {
      title: "Answer a question",
      description:
        "Answer the question a Work Item's Foreman asks the Operator; the item goes on.",
      inputSchema: { ...itemId, answer: z.string().trim().min(1).max(5000) },
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ id, answer }) => {
      if (!itemOf(id)) return refused(`Work Item #${id} not found.`);
      const question = pending(id, "question");
      if (!question) return refused(`No question waits on you in #${id}.`);
      try {
        owner(id).answerApproval(question.id, {
          approved: false,
          answer,
          via: ctx.via,
        });
      } catch (error) {
        return refused(reasonOf(error));
      }
      return done(`Answered #${id}.`, { item: id });
    },
  );

  /** A done action's line in the item's thread, as the Operator's, via the token. */
  const record = (id: number, body: string) =>
    store.addMessage(id, "human", body, meta);

  server.registerTool(
    "retry",
    {
      title: "Retry a failed run",
      description:
        "Retry a Work Item's failed agent run, as the Retry button does.",
      inputSchema: itemId,
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ id }) => {
      if (!itemOf(id)) return refused(`Work Item #${id} not found.`);
      const result = owner(id).retry(id);
      if (!result.ok) return refused(result.reason);
      record(id, "Retried the failed run.");
      return done(`Retrying #${id} (run ${result.run.id}).`, {
        item: id,
        run: result.run.id,
      });
    },
  );

  server.registerTool(
    "raise_budget",
    {
      title: "Raise a Work Item's budget",
      description:
        "Raise the budget of a Work Item paused at its budget, as Raise budget does.",
      inputSchema: itemId,
      annotations: { ...ACT, destructiveHint: false, idempotentHint: false },
    },
    async ({ id }) => {
      if (!itemOf(id)) return refused(`Work Item #${id} not found.`);
      const result = owner(id).raiseBudget(id);
      if (!result.ok) return refused(result.reason);
      record(id, `Raised the budget to $${result.item.budget_usd.toFixed(2)}.`);
      return done(
        `Raised the budget of #${id} to $${result.item.budget_usd.toFixed(2)}.`,
        {
          item: id,
          budgetUsd: result.item.budget_usd,
        },
      );
    },
  );

  server.registerTool(
    "stop",
    {
      title: "Stop a Work Item's runs",
      description:
        "Stop the runs a Work Item has running. It stays open; message it, or retry, to go on.",
      inputSchema: itemId,
      annotations: { ...ACT, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      if (!itemOf(id)) return refused(`Work Item #${id} not found.`);
      const stopped = store
        .runs(id)
        .filter((r) => r.status === "running")
        .filter((r) => owner(id).stopRun(r.id).ok);
      if (!stopped.length) return refused(`Nothing runs in #${id}.`);
      record(
        id,
        `Stopped ${stopped.length} run${stopped.length === 1 ? "" : "s"}.`,
      );
      return done(
        `Stopped ${stopped.length} run${stopped.length === 1 ? "" : "s"} of #${id}.`,
        {
          item: id,
          runs: stopped.map((r) => r.id),
        },
      );
    },
  );

  server.registerTool(
    "cancel_work_item",
    {
      title: "Cancel a Work Item",
      description: "Cancel a Work Item: its runs stop and it closes, unmerged.",
      inputSchema: itemId,
      annotations: { ...ACT, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const item = itemOf(id);
      if (!item) return refused(`Work Item #${id} not found.`);
      if (item.stage === "complete" || item.stage === "cancelled")
        return refused("The work item is closed.");
      record(id, "Cancelled.");
      await owner(id).cancel(id);
      return done(`Cancelled #${id}.`, { item: id });
    },
  );
}
