// Conversations over HTTP (ADR 0007): the feeds of a factory and of Home,
// one Conversation with its messages and turns, starting one, posting to
// one, and a stream of its new messages.
import { Hono } from "hono";
import { streamSSE } from "./sse.ts";
import { validator } from "hono/validator";
import { z } from "zod";

import type {
  ChangeEvent,
  Conversation,
  ConversationMessage,
  ConversationSummary,
  RunStatus,
  Store,
  TitleSource,
  WorkItem,
} from "../db.ts";
import { TITLE_LENGTH } from "../db/conversations.ts";
import { dailySpend } from "../orchestrator/daily-budget.ts";
import type { Streaming } from "../orchestrator/conversation-live.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { answerCommand, type Command, parseCommand } from "./commands.ts";
import { makeConversationWorkItems } from "./conversation-work.ts";
import { type InboxEntryDto, inboxEntry } from "./inbox.ts";
import { linkOf } from "./items.ts";
import { parseMentions } from "../domain/mentions.ts";
import {
  isNumberQuestion,
  isReportCommand,
  postReport,
  type ReportDto,
} from "./report.ts";

/** How often an open stream writes a comment, so proxies keep it open. */
const HEARTBEAT_MS = 15_000;
/** The most Conversations a feed returns. */
export const FEED_LIMIT = 100;

export interface ConversationMessageDto {
  id: number;
  author: ConversationMessage["author"];
  /** The slug of the factory whose Foreman wrote it; null unless a Foreman did. */
  factory: string | null;
  runId: number | null;
  body: string;
  /** What it carries beside its text: tools used and cost, or a held notice. */
  meta: unknown;
  createdAt: string;
}

/** A `conversation_delta` event: what a turn has written so far, and the tools it started. */
export type ConversationDeltaDto = Streaming;

export interface ConversationSummaryDto {
  id: number;
  /** The factory's slug; null for Home. */
  factory: string | null;
  title: string;
  /** Where the title came from (#183): the first message, Nakara, the chat model, or a rename. */
  titleSource: TitleSource;
  /** When it was archived (#183); null while it is in the feed. */
  archivedAt: string | null;
  /** The newest message the Operator has read (#183): the "New" line goes after it. */
  readMessageId: number;
  createdAt: string;
  updatedAt: string;
  replyCount: number;
  lastMessage: ConversationMessageDto | null;
  /** The slugs of the factories whose Foreman answered, for the reply faces. */
  foremen: string[];
  /** The Work Items made from it (#145), oldest first. */
  workItems: number[];
  /** An answer offers a Work Item and none was made after it (#183). */
  offerWaiting: boolean;
  /** Messages from the Foreman or Nakara past the Operator's read mark (#183). */
  unread: number;
  /** Its report card, when it began with `/report` (#146): the feed shows it as the post. */
  report: ReportDto | null;
}

export interface ConversationTurnDto {
  id: number;
  factory: string;
  status: RunStatus;
  costUsd: number;
  startedAt: string;
  endedAt: string | null;
}

/** A Work Item a Conversation made, as its live card shows it (#180). */
export interface ConversationWorkItemDto {
  id: number;
  title: string;
  /** The slug of its factory. */
  factory: string;
  stage: WorkItem["stage"];
  status: WorkItem["status"];
  prUrl: string | null;
  /** What it needs from the Operator, as in the Inbox; null when nothing. */
  needsYou: Pick<
    InboxEntryDto,
    "kind" | "label" | "summary" | "approval"
  > | null;
}

export interface ConversationDetailDto {
  conversation: Omit<
    ConversationSummaryDto,
    | "lastMessage"
    | "replyCount"
    | "foremen"
    | "workItems"
    | "report"
    | "offerWaiting"
    | "unread"
  >;
  messages: ConversationMessageDto[];
  turns: ConversationTurnDto[];
  /** The slugs of the factories whose Foreman answers the next message. */
  answering: string[];
  /** The Work Items made from it (#145), oldest first, each live (#180). */
  workItems: ConversationWorkItemDto[];
  /** Today's spend (UTC day) of a factory's Conversation against its Daily Budget; null in Home. */
  dailyBudget: { capUsd: number | null; spentUsd: number } | null;
}

/** A Work Item drafted in a Conversation, as the Operator left it. */
const draft = z.object({
  title: z.string().trim().min(1, "The title is required.").max(200),
  request: z.string().trim().min(1, "The request is required."),
  repo: z.string().nullable().default(null),
  spec: z.boolean().default(false),
  /** At Home: the factory of the Foreman whose answer it is made from (#147). */
  factory: z.string().optional(),
});
const draftBody = validator("json", (value, c) => {
  const parsed = draft
    .extend({
      /**
       * Linked Work Items (#148), in order: each waits for the one before,
       * the first for this one. Each in its named factory, or this one's.
       */
      linked: z.array(draft).max(3).default([]),
    })
    .safeParse(value);
  if (!parsed.success)
    return c.json(
      apiError("invalid", parsed.error.issues[0]?.message ?? "Invalid input"),
      400,
    );
  return parsed.data;
});

/** The most of a Conversation a Work Item made from it carries (#180). */
export const TRANSCRIPT_CHARS = 16_000;

/**
 * A Conversation as its Work Item's Foreman reads it (#180): who said what,
 * oldest first, cut from the oldest end to TRANSCRIPT_CHARS.
 */
export function transcript(store: Store, conversationId: number): string {
  const slugs = slugsOf(store);
  const lines = store.repos.conversations.messages(conversationId).map((m) => {
    const who =
      m.author === "operator"
        ? "Operator"
        : m.author === "foreman"
          ? `Foreman${m.factory_id === null ? "" : ` of #${slugs.get(m.factory_id) ?? ""}`}`
          : "Nakara";
    return `**${who}:** ${m.body}`;
  });
  const kept: string[] = [];
  let size = 0;
  for (const line of lines.reverse()) {
    if (size + line.length > TRANSCRIPT_CHARS) break;
    kept.unshift(line);
    size += line.length + 2;
  }
  // Even one message too long for the cap keeps its newest end.
  if (!kept.length && lines[0]) kept.push(lines[0].slice(-TRANSCRIPT_CHARS));
  const left = lines.length - kept.length;
  return [
    ...(left > 0 ? [`(${left} earlier messages left out)`] : []),
    ...kept,
  ].join("\n\n");
}

const slugsOf = (store: Store) =>
  new Map(store.repos.factories.factories().map((f) => [f.id, f.slug]));

export function messageDto(
  m: ConversationMessage,
  slugs: ReadonlyMap<number, string>,
): ConversationMessageDto {
  return {
    id: m.id,
    author: m.author,
    factory: m.factory_id === null ? null : (slugs.get(m.factory_id) ?? null),
    runId: m.run_id,
    body: m.body,
    meta: m.meta === null ? null : JSON.parse(m.meta),
    createdAt: m.created_at,
  };
}

const conversationDto = (
  c: Conversation,
  slugs: ReadonlyMap<number, string>,
) => ({
  id: c.id,
  factory: c.factory_id === null ? null : (slugs.get(c.factory_id) ?? null),
  title: c.title,
  titleSource: c.title_source,
  archivedAt: c.archived_at,
  readMessageId: c.read_message_id,
  createdAt: c.created_at,
  updatedAt: c.updated_at,
});

/** A feed: a factory's Conversations (null: Home), newest activity first. */
export function readFeed(
  store: Store,
  factoryId: number | null,
  limit = FEED_LIMIT,
  { archived = false }: { archived?: boolean } = {},
): ConversationSummaryDto[] {
  const slugs = slugsOf(store);
  const feed: ConversationSummary[] = store.repos.conversations.feed(
    factoryId,
    limit,
    { archived },
  );
  const last = store.repos.conversations.messagesById(
    feed.map((c) => c.last_message_id),
  );
  const foremen = store.repos.conversations.foremenOf(feed.map((c) => c.id));
  const made = store.repos.items.itemsOfConversations(feed.map((c) => c.id));
  const reports = store.repos.conversations.reportsOf(feed.map((c) => c.id));
  const offers = store.repos.conversations.offersWaiting(feed.map((c) => c.id));
  const unread = store.repos.conversations.unreadCounts(feed.map((c) => c.id));
  return feed.map((c) => {
    const message = last.get(c.last_message_id);
    return {
      ...conversationDto(c, slugs),
      replyCount: c.reply_count,
      lastMessage: message ? messageDto(message, slugs) : null,
      foremen: (foremen.get(c.id) ?? []).map((f) => slugs.get(f) ?? ""),
      workItems: (made.get(c.id) ?? []).map((i) => i.id),
      offerWaiting: offers.has(c.id),
      unread: unread.get(c.id) ?? 0,
      report: (reports.get(c.id) as ReportDto | undefined) ?? null,
    };
  });
}

/** One Conversation with every message and turn; undefined when there is none. */
export function readConversation(
  store: Store,
  id: number,
  answering: (c: Conversation) => number[],
): ConversationDetailDto | undefined {
  const conversation = store.repos.conversations.conversation(id);
  if (!conversation) return undefined;
  const slugs = slugsOf(store);
  return {
    conversation: conversationDto(conversation, slugs),
    messages: store.repos.conversations
      .messages(id)
      .map((m) => messageDto(m, slugs)),
    turns: store.repos.runs.conversationTurns(id).map((t) => ({
      id: t.id,
      factory: slugs.get(t.factory_id) ?? "",
      status: t.status,
      costUsd: t.cost_usd,
      startedAt: t.started_at,
      endedAt: t.ended_at,
    })),
    answering: answering(conversation).map((f) => slugs.get(f) ?? ""),
    workItems: (
      store.repos.items
        .itemsOfConversations([conversation.id])
        .get(conversation.id) ?? []
    ).flatMap(({ id }) => {
      const item = store.item(id);
      if (!item) return [];
      // What it needs from you, as the Inbox shows it, with the approval to act on.
      const entry = inboxEntry(
        item,
        store.runs(id),
        store.approvals(id),
        store.messages(id),
        slugs.get(item.factory_id),
        linkOf(store, item),
      );
      return [
        {
          id,
          title: item.title,
          factory: slugs.get(item.factory_id) ?? "",
          stage: item.stage,
          status: item.status,
          prUrl: item.pr_url,
          needsYou: entry && {
            kind: entry.kind,
            label: entry.label,
            summary: entry.summary,
            approval: entry.approval,
          },
        },
      ];
    }),
    dailyBudget:
      conversation.factory_id === null
        ? null
        : (({ capUsd, spentUsd }) => ({ capUsd, spentUsd }))(
            dailySpend(store, conversation.factory_id, new Date()),
          ),
  };
}

const apiError = (code: string, message: string) => ({
  error: { code, message },
});

const messageBody = validator("json", (value, c) => {
  const parsed = z
    .object({ message: z.string().trim().min(1).max(20_000) })
    .safeParse(value);
  if (!parsed.success)
    return c.json(apiError("invalid", "Write a message"), 400);
  return parsed.data;
});

/** A rename (#183): the stored title's limit, after trimming. */
const renameBody = validator("json", (value, c) => {
  const parsed = z
    .object({
      title: z
        .string()
        .trim()
        .min(1, "Write a title.")
        .max(TITLE_LENGTH, `A title is at most ${TITLE_LENGTH} characters.`),
    })
    .safeParse(value);
  if (!parsed.success)
    return c.json(
      apiError("invalid", parsed.error.issues[0]?.message ?? "Write a title."),
      400,
    );
  return parsed.data;
});

/** A factory's feed, or with `?archived=1` its archived Conversations (#183). */
const feedQuery = validator("query", (value, c) => {
  const parsed = z
    .object({ archived: z.literal("1").optional() })
    .strict()
    .safeParse(value);
  if (!parsed.success)
    return c.json(
      apiError("invalid", "List archived Conversations with ?archived=1"),
      400,
    );
  return parsed.data;
});

/** ⌘K's Conversation search (#183): a query of 2 or more characters finds anything. */
const searchQuery = validator("query", (value, c) => {
  const parsed = z
    .object({ q: z.string().trim().max(200) })
    .strict()
    .safeParse(value);
  if (!parsed.success)
    return c.json(apiError("invalid", "Search with ?q=<text>"), 400);
  return parsed.data;
});

/** The Operator read up to a message (#183). */
const readBody = validator("json", (value, c) => {
  const parsed = z
    .object({ messageId: z.number().int().nonnegative() })
    .strict()
    .safeParse(value);
  if (!parsed.success)
    return c.json(apiError("invalid", "Send { messageId }"), 400);
  return parsed.data;
});

/** Unread Conversations per factory slug, and at Home (#183): the sidebar and rail. */
export interface UnreadDto {
  factories: Record<string, number>;
  home: number;
}

/** A Conversation ⌘K found: enough to name it and open it in its feed. */
export interface ConversationHitDto {
  id: number;
  /** The factory's slug; null for Home. */
  factory: string | null;
  title: string;
  archived: boolean;
}

const idParam = validator("param", (value, c) => {
  const parsed = z.coerce.number().int().positive().safeParse(value.id);
  if (!parsed.success)
    return c.json(apiError("invalid", "Conversation id must be a number"), 400);
  return { id: parsed.data };
});

const homeQuery = validator("query", (value, c) => {
  const parsed = z
    .object({ home: z.literal("1"), archived: z.literal("1").optional() })
    .strict()
    .safeParse(value);
  if (!parsed.success)
    return c.json(
      apiError("invalid", "List Home's Conversations with ?home=1"),
      400,
    );
  return parsed.data;
});

/** The cursor of a message stream: Last-Event-ID on a reconnect, else ?after, else 0. */
const cursor = (header: string | undefined, after: string | undefined) => {
  const value = Number(header ?? after ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
};

/** A Conversation that begins with a command is titled by it. */
const TITLES = {
  inbox: "Inbox",
  prs: "Open pull requests",
  status: "Status",
  report: "Report",
  approve: "Approve",
  answer: "Answer",
  changes: "Changes",
  stop: "Stop",
} as const;

export function conversationRoutes(registry: FactoryRegistry) {
  const store = registry.store;
  const service = registry.conversations;
  const factoryId = (slug: string) => registry.get(slug)?.record?.id;
  const started = (result: ReturnType<typeof service.start>) => {
    const slugs = slugsOf(store);
    return {
      conversation: conversationDto(result.conversation, slugs),
      message: messageDto(result.message, slugs),
      turns: result.turns.map((t) => t.id),
    };
  };

  /** Start a Conversation; one that begins with /report is a report post, with no turn. */
  /**
   * Who a message asks (#147): the Foremen of the factories it mentions, in
   * order, else those answering() gives. At Home with no Foreman named or
   * taking part, Nakara answers instead: the report for a number question,
   * else a word on who could answer. An @agent mention gets a note.
   */
  const plan = (
    factory: number | null,
    conversation: Conversation | undefined,
    message: string,
  ) => {
    const factories = store.repos.factories.factories();
    const agents = registry.factories.flatMap((f) =>
      [...(f.definition?.agents.values() ?? [])]
        .filter((a) => a.type !== "FOREMAN")
        .map((a) => a.name),
    );
    const mentioned = parseMentions(message, {
      factories: factories.map((f) => f.slug),
      agents,
    });
    const named = mentioned.factories.flatMap((slug) =>
      factories.filter((f) => f.slug === slug).map((f) => f.id),
    );
    const notes: string[] = mentioned.agents.map(
      (agent) =>
        `Agents answer inside a Work Item, so @${agent} won't here. Mention a factory's Foreman, or make this a Work Item.`,
    );
    const nobody =
      !named.length &&
      factory === null &&
      !(conversation && service.answering(conversation).length);
    let report = false;
    if (nobody && !mentioned.agents.length) {
      const [a, b] = factories.map((f) => `@${f.slug}`);
      if (isNumberQuestion(message)) report = true;
      else
        notes.push(
          `Who should answer? Mention a factory's Foreman, like ${b ? `${a} or ${b}` : a}, or type /report.`,
        );
    }
    return {
      answering: named.length ? named : nobody ? [] : undefined,
      after: (target: Conversation) => {
        for (const note of notes)
          store.repos.conversations.addMessage(target.id, {
            author: "nakara",
            body: note,
          });
        if (report) postReport(store, target);
      },
    };
  };

  /** A command's answer from data (#181), as Nakara: no Foreman, no Run. */
  const answer = (conversation: Conversation, command: Command) =>
    store.repos.conversations.addMessage(conversation.id, {
      author: "nakara",
      body: answerCommand(registry, command, {
        factoryId: conversation.factory_id,
        links: "",
      }),
      meta: { command: command.name },
    });

  const start = (factory: number | null, message: string) => {
    const command = parseCommand(message);
    if (command && command.name !== "report") {
      const { conversation, message: asked } = store.repos.conversations.start(
        factory,
        message.trim(),
        TITLES[command.name],
      );
      answer(conversation, command);
      const slugs = slugsOf(store);
      return {
        conversation: conversationDto(conversation, slugs),
        message: messageDto(asked, slugs),
        turns: [] as number[],
      };
    }
    if (!isReportCommand(message)) {
      const { answering, after } = plan(factory, undefined, message);
      const result = service.start(factory, message, answering);
      after(result.conversation);
      return started(result);
    }
    const { conversation, message: asked } = store.repos.conversations.start(
      factory,
      "/report",
      "Report",
    );
    postReport(store, conversation);
    const slugs = slugsOf(store);
    return {
      conversation: conversationDto(conversation, slugs),
      message: messageDto(asked, slugs),
      turns: [] as number[],
    };
  };

  return (
    new Hono()
      .get("/f/:slug/conversations", feedQuery, (c) => {
        const id = factoryId(c.req.param("slug"));
        if (id === undefined)
          return c.json(apiError("not_found", "Factory not found"), 404);
        const archived = c.req.valid("query").archived === "1";
        return c.json(
          { conversations: readFeed(store, id, FEED_LIMIT, { archived }) },
          200,
        );
      })
      .post("/f/:slug/conversations", messageBody, (c) => {
        const id = factoryId(c.req.param("slug"));
        if (id === undefined)
          return c.json(apiError("not_found", "Factory not found"), 404);
        return c.json(start(id, c.req.valid("json").message), 201);
      })
      .get("/conversations", homeQuery, (c) => {
        const archived = c.req.valid("query").archived === "1";
        return c.json(
          { conversations: readFeed(store, null, FEED_LIMIT, { archived }) },
          200,
        );
      })
      // Unread Conversations per factory and at Home (#183), archived ones not counted.
      .get("/conversations/unread", (c) => {
        const slugs = slugsOf(store);
        const unread: UnreadDto = { factories: {}, home: 0 };
        for (const row of store.repos.conversations.unreadByFactory()) {
          if (row.factory_id === null) unread.home = row.conversations;
          else {
            const slug = slugs.get(row.factory_id);
            if (slug) unread.factories[slug] = row.conversations;
          }
        }
        return c.json(unread, 200);
      })
      // ⌘K (#183): titles in every factory and Home, archived ones included.
      .get("/conversations/search", searchQuery, (c) => {
        const { q } = c.req.valid("query");
        const slugs = slugsOf(store);
        const conversations: ConversationHitDto[] =
          q.length < 2
            ? []
            : store.repos.conversations.search(q, 20).map((hit) => ({
                id: hit.id,
                factory:
                  hit.factory_id === null
                    ? null
                    : (slugs.get(hit.factory_id) ?? null),
                title: hit.title,
                archived: hit.archived_at !== null,
              }));
        return c.json({ conversations }, 200);
      })
      .post("/conversations", messageBody, (c) =>
        c.json(start(null, c.req.valid("json").message), 201),
      )
      .get("/conversations/:id", idParam, (c) => {
        const dto = readConversation(store, c.req.valid("param").id, (conv) =>
          service.answering(conv),
        );
        if (!dto)
          return c.json(apiError("not_found", "Conversation not found"), 404);
        return c.json(dto, 200);
      })
      // The Operator renames a Conversation (#183); it never gets an auto-title after.
      .patch("/conversations/:id", idParam, renameBody, (c) => {
        const { id } = c.req.valid("param");
        if (!store.repos.conversations.conversation(id))
          return c.json(apiError("not_found", "Conversation not found"), 404);
        store.repos.conversations.setTitle(
          id,
          c.req.valid("json").title,
          "operator",
        );
        const renamed = store.repos.conversations.conversation(id);
        if (!renamed)
          return c.json(apiError("not_found", "Conversation not found"), 404);
        return c.json(
          { conversation: conversationDto(renamed, slugsOf(store)) },
          200,
        );
      })
      // The Operator read up to a message (#183); the mark only moves forward.
      .post("/conversations/:id/read", idParam, readBody, (c) => {
        const { id } = c.req.valid("param");
        if (!store.repos.conversations.conversation(id))
          return c.json(apiError("not_found", "Conversation not found"), 404);
        store.repos.conversations.markRead(id, c.req.valid("json").messageId);
        const read = store.repos.conversations.conversation(id);
        if (!read)
          return c.json(apiError("not_found", "Conversation not found"), 404);
        return c.json(
          { conversation: conversationDto(read, slugsOf(store)) },
          200,
        );
      })
      // Archive a Conversation, or bring it back to the feed (#183).
      .post("/conversations/:id/archive", idParam, (c) => {
        const { id } = c.req.valid("param");
        store.repos.conversations.archive(id);
        const archived = store.repos.conversations.conversation(id);
        if (!archived)
          return c.json(apiError("not_found", "Conversation not found"), 404);
        return c.json(
          { conversation: conversationDto(archived, slugsOf(store)) },
          200,
        );
      })
      .post("/conversations/:id/unarchive", idParam, (c) => {
        const { id } = c.req.valid("param");
        store.repos.conversations.unarchive(id);
        const back = store.repos.conversations.conversation(id);
        if (!back)
          return c.json(apiError("not_found", "Conversation not found"), 404);
        return c.json(
          { conversation: conversationDto(back, slugsOf(store)) },
          200,
        );
      })
      .post("/conversations/:id/messages", idParam, messageBody, (c) => {
        const { id } = c.req.valid("param");
        const { message } = c.req.valid("json");
        const conversation = store.repos.conversations.conversation(id);
        const command = parseCommand(message);
        // A command answers from data (#181): no Foreman is asked.
        if (conversation && command && command.name !== "report") {
          const asked = store.repos.conversations.addMessage(id, {
            author: "operator",
            body: message.trim(),
          });
          answer(conversation, command);
          return c.json(
            { message: messageDto(asked, slugsOf(store)), turns: [] },
            201,
          );
        }
        // /report answers from the factories' data: no Foreman is asked.
        if (conversation && isReportCommand(message)) {
          const asked = store.repos.conversations.addMessage(id, {
            author: "operator",
            body: "/report",
          });
          postReport(store, conversation);
          return c.json(
            { message: messageDto(asked, slugsOf(store)), turns: [] },
            201,
          );
        }
        const planned =
          conversation && plan(conversation.factory_id, conversation, message);
        const asked = service.reply(id, message, planned?.answering);
        if (asked && conversation) planned?.after(conversation);
        if (!asked)
          return c.json(apiError("not_found", "Conversation not found"), 404);
        return c.json(
          {
            message: messageDto(asked.message, slugsOf(store)),
            turns: asked.turns.map((t) => t.id),
          },
          201,
        );
      })
      // Make a Work Item from this Conversation (#145), through the same
      // checks as New work; its request links back, and the Conversation
      // says what was made.
      .post("/conversations/:id/work-items", idParam, draftBody, async (c) => {
        const made = await makeConversationWorkItems(
          registry,
          c.req.valid("param").id,
          c.req.valid("json"),
        );
        if (!made.ok) return c.json({ error: made.error }, made.status);
        return c.json({ item: made.item, items: made.items }, 201);
      })
      // Stop the turn answering in this Conversation (#144), as Stop on its
      // run page does: a running one keeps what it wrote.
      .post("/conversations/:id/stop", idParam, (c) => {
        const { id } = c.req.valid("param");
        if (!store.repos.conversations.conversation(id))
          return c.json(apiError("not_found", "Conversation not found"), 404);
        const answering = store.repos.runs
          .conversationTurns(id)
          .filter((t) => t.status === "queued" || t.status === "running");
        const stopped = answering.filter(
          (t) => registry.byFactoryId(t.factory_id)?.stopRun(t.id).ok,
        );
        if (!stopped.length)
          return c.json(
            apiError("policy", "No Foreman is answering in this Conversation."),
            409,
          );
        return c.json({ turns: stopped.map((t) => t.id) }, 202);
      })
      // New messages as `conversation_message` events, each with its id, so a
      // reconnect resumes after the last one it got; what the Foreman is
      // writing as `conversation_delta`, the text so far, with no id.
      .get("/conversations/:id/events", idParam, (c) => {
        const { id } = c.req.valid("param");
        if (!store.repos.conversations.conversation(id))
          return c.json(apiError("not_found", "Conversation not found"), 404);
        let after = cursor(c.req.header("last-event-id"), c.req.query("after"));
        return streamSSE(c, async (stream) => {
          let wake = () => {};
          // Set by a change that lands while messages are being sent, so it is not missed.
          let dirty = true;
          const onChange = (event: ChangeEvent) => {
            if (event.type !== "conversation" || event.id !== String(id))
              return;
            dirty = true;
            wake();
          };
          // Only the latest text matters: a newer delta replaces a pending one.
          const live = registry.conversationLive;
          let delta: Streaming | undefined = live.streaming(id);
          const onDelta = (event: Streaming) => {
            if (event.conversationId !== id) return;
            delta = event;
            wake();
          };
          live.on("delta", onDelta);
          const heartbeat = setInterval(() => {
            void stream.write(": heartbeat\n\n").catch(() => stream.abort());
          }, HEARTBEAT_MS);
          store.changes.on("change", onChange);
          stream.onAbort(() => wake());
          try {
            while (!stream.aborted) {
              dirty = false;
              const slugs = slugsOf(store);
              for (const m of store.repos.conversations.messages(id, after)) {
                await stream.writeSSE({
                  event: "conversation_message",
                  id: String(m.id),
                  data: JSON.stringify(messageDto(m, slugs)),
                });
                after = m.id;
              }
              if (delta) {
                const sending = delta;
                delta = undefined;
                await stream.writeSSE({
                  event: "conversation_delta",
                  data: JSON.stringify(sending),
                });
              }
              if (!dirty && !delta && !stream.aborted)
                await new Promise<void>((resolve) => {
                  wake = resolve;
                });
            }
          } finally {
            clearInterval(heartbeat);
            store.changes.off("change", onChange);
            live.off("delta", onDelta);
          }
        });
      })
  );
}
