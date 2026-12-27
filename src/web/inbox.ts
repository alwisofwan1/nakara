import {
  type Approval,
  type Learning,
  linkClosed,
  type LinkedItem,
  linkLabel,
  type Message,
  type Run,
  type Store,
  type WorkItem,
} from "../db.ts";
import { LEARNING_MAX_LINES, LEARNING_MAX_CHARS } from "../definition/write.ts";
import { z } from "zod";
import { LOGIN_HARNESSES, type LoginHarness } from "../harness/auth.ts";
import { dailyBudgetHeld } from "../orchestrator/daily-budget.ts";
import {
  type ChipDto,
  type Icon,
  itemView,
  LINK_CLOSED,
  linksOf,
  type NeedsYouKind,
  RUN_LIMIT_REACHED,
  refLabel,
  type Tone,
} from "./items.ts";
import { type LoginFailureDto, loginFailure } from "./logins.ts";

export type InboxKind = Exclude<NeedsYouKind, "none">;
export const INBOX_KINDS = ["question", "spec", "pr", "failed"] as const;

export interface InboxEventDto {
  at: string;
  icon: Icon;
  tone: Tone;
  text: string;
}

export interface InboxEntryDto {
  kind: InboxKind;
  itemId: number;
  /** The slug of the item's factory. */
  factory: string;
  title: string;
  /** Why the item needs you, e.g. "Budget exhausted". */
  label: string;
  /** The spec summary, the question, or what is ready or broken. */
  summary: string;
  /** When the item started needing you. */
  at: string;
  chips: ChipDto[];
  costUsd: number;
  prUrl: string | null;
  /** The pending spec approval or question this entry acts on. */
  approval: {
    id: number;
    prompt: string;
    refUrl: string | null;
    options: string[];
  } | null;
  /** The latest agent runs and messages, oldest first. */
  recent: InboxEventDto[];
}

/** A reload that widens what a factory's agents can reach and waits for the operator. */
export interface InboxReachDto {
  factory: string;
  /** The reach lines the reload adds. */
  added: string[];
}

/** A factory its Daily Budget holds while work waits: nothing starts until it resets or the Operator raises it. */
export interface InboxBudgetDto {
  factory: string;
  spentUsd: number;
  capUsd: number;
  /** The next 00:00 UTC. */
  resetsAt: string;
}

/** A lesson a reflect run proposed after a correction; approving writes it to the factory's learnings skill. */
export interface InboxLessonDto {
  id: number;
  factory: string;
  itemId: number;
  itemTitle: string;
  lines: string[];
  /** The mistake the lesson targets. */
  mistake: string;
  /** The reflect run thinks a lint rule, type or test should hold it instead. */
  suggestCheck: boolean;
  at: string;
}

/** A harness that needs a new login: its last run failed on the login. */
export interface InboxLoginDto extends LoginFailureDto {
  harness: LoginHarness;
  /** The slug of the failed run's factory. */
  factory: string;
}

export interface InboxDto {
  /** Newest first. */
  entries: InboxEntryDto[];
  /** Held reloads, one per factory at most. */
  reach: InboxReachDto[];
  /** Factories their Daily Budget holds while work waits, one entry each. */
  budget: InboxBudgetDto[];
  /** Pending lessons, oldest first. */
  lessons: InboxLessonDto[];
  /** Harnesses whose last run failed on their login (#88). */
  logins: InboxLoginDto[];
  /** Connectors whose reads fail, once each time they begin failing (#243, Q6). */
  connectors: InboxConnectorDto[];
  /** Rules proposed or applied, one entry per factory at most. */
  rules: InboxRulesDto[];
  counts: Record<InboxKind | "all", number>;
}

/** A Connector whose last read or Test failed (#243, Q6). */
export interface InboxConnectorDto {
  factory: string;
  connector: string;
  /** Why, in the Operator's words when a Test said so; else the gate's error. */
  reason: string;
  /** When it began failing. */
  since: string;
}

/** What a rules check or a Foreman proposed or applied, until the Operator decides or dismisses it. */
export interface InboxRulesDto {
  factory: string;
  /** The last open proposal; dismissing hides it and earlier ones. */
  last: number;
  /** Rules that wait for the Operator. */
  waiting: number;
  /** Rules Nakara applied that can be undone. */
  applied: number;
  at: string;
}

const CONNECTOR_READ = /^connector:(\d+):(.+):last$/;

/** The kv key that remembers which failing a Connector's Inbox card was dismissed for. */
export const connectorDismissKey = (factoryId: number, name: string) =>
  `connector:${factoryId}:${name}:dismissed`;

/**
 * Connectors failing now, each shown once per failing: dismissing hides it
 * until it recovers and fails again.
 */
function connectorsFailing(
  store: Store,
  factoryId: number | null | undefined,
): InboxConnectorDto[] {
  const slugs = new Map(
    store.repos.factories.factories().map((f) => [f.id, f.slug]),
  );
  return store.repos.kv.kvKeys("connector:").flatMap((key) => {
    const match = CONNECTOR_READ.exec(key);
    if (!match) return [];
    const id = Number(match[1]);
    const name = match[2] ?? "";
    const slug = slugs.get(id);
    if (!slug || (factoryId != null && id !== factoryId)) return [];
    let read: {
      error?: string;
      explain?: string;
      at?: string;
      failingSince?: string;
    };
    try {
      read = JSON.parse(store.getKv(key) ?? "{}");
    } catch {
      return [];
    }
    if (!read.error) return [];
    const since = read.failingSince ?? read.at ?? "";
    if (store.getKv(connectorDismissKey(id, name)) === since) return [];
    return [
      {
        factory: slug,
        connector: name,
        reason: read.explain ?? read.error,
        since,
      },
    ];
  });
}

export const RECENT_LIMIT = 5;

const firstLine = (text: string, max = 140) => {
  const line = text.trim().split("\n", 1)[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function parseOptions(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((option): option is string => typeof option === "string")
      : [];
  } catch {
    return [];
  }
}

const RUN_TEXT: Record<Run["status"], (run: Run) => string> = {
  queued: (run) => `Foreman dispatched ${run.agent}`,
  running: (run) => `Foreman dispatched ${run.agent}`,
  succeeded: (run) => `${run.agent} finished`,
  failed: (run) => `${run.agent} run #${run.id} failed`,
  cancelled: (run) => `${run.agent} run #${run.id} was cancelled`,
  interrupted: (run) =>
    `${run.agent} run #${run.id} was interrupted by a restart`,
};

function recentEvents(runs: Run[], messages: Message[]): InboxEventDto[] {
  const events: InboxEventDto[] = [
    ...runs
      .filter((run) => run.role === "agent")
      .map((run) => ({
        at: run.ended_at ?? run.started_at,
        icon: "bot" as const,
        tone: (run.status === "failed" ? "bad" : "muted") as Tone,
        text: RUN_TEXT[run.status](run),
      })),
    ...messages.map((message) =>
      message.author === "factory"
        ? {
            at: message.created_at,
            icon: "sparkles" as const,
            tone: "accent" as const,
            text: `Foreman: ${firstLine(message.body)}`,
          }
        : {
            at: message.created_at,
            icon: "user" as const,
            tone: "muted" as const,
            text: `You: ${firstLine(message.body)}`,
          },
    ),
  ];
  return events.sort((a, b) => a.at.localeCompare(b.at)).slice(-RECENT_LIMIT);
}

function failureSummary(
  item: WorkItem,
  label: string,
  runs: Run[],
  messages: Message[],
): string {
  if (label === "Budget exhausted")
    return `Spent $${item.cost_usd.toFixed(2)} of the $${item.budget_usd.toFixed(2)} budget.`;
  if (label === RUN_LIMIT_REACHED)
    return `Started ${item.run_count} of the ${item.max_runs} runs allowed (foreman turns and failed runs included).`;
  const failed = runs.findLast((run) => run.role === "agent");
  if (label === "Run failed" && failed)
    return `${failed.agent} run #${failed.id} failed${failed.error ? `: ${firstLine(failed.error)}` : "."}`;
  const said = messages.findLast((message) => message.author === "factory");
  return said ? firstLine(said.body) : "Paused until you reply.";
}

/** What the Operator decides when Work Items it waits for closed unmerged (#148, #46). */
function closedLinks(closed: LinkedItem[]): string {
  const names = closed.map(
    (l) => `${linkLabel(l)}${l.title ? ` (${l.title})` : ""}`,
  );
  return names.length === 1
    ? `It waits for ${names[0]}, which closed without merging. Go on without it, or cancel this one.`
    : `It waits for ${names.slice(0, -1).join(", ")} and ${names.at(-1)}, which closed without merging. Go on without each of them, or cancel this one.`;
}

/** Pure view of one item in the Inbox, or null when it does not need you. */
export function inboxEntry(
  item: WorkItem,
  runs: Run[],
  approvals: Approval[],
  messages: Message[],
  factory = "",
  /** The Work Items it waits for (#148, #46). */
  links: readonly LinkedItem[] = [],
): InboxEntryDto | null {
  const view = itemView(item, runs, approvals, links);
  const kind = view.needsYou.kind;
  if (kind === "none") return null;
  const approval =
    kind === "spec" || kind === "question"
      ? approvals.find((a) => a.status === "pending" && a.kind === kind)
      : undefined;
  const label = view.needsYou.label ?? "";
  const summary = approval
    ? approval.prompt
    : kind === "pr"
      ? `${item.pr_url ? `PR ${refLabel(item.pr_url, false)}` : "The PR"} is ready for review and merge.`
      : label === LINK_CLOSED
        ? closedLinks(links.filter(linkClosed))
        : failureSummary(item, label, runs, messages);
  return {
    kind,
    itemId: item.id,
    factory,
    title: item.title,
    label,
    summary,
    at: approval?.created_at ?? item.updated_at,
    chips: view.chips,
    costUsd: item.cost_usd,
    prUrl: item.pr_url,
    approval: approval
      ? {
          id: approval.id,
          prompt: approval.prompt,
          refUrl: approval.ref_url,
          options: parseOptions(approval.options),
        }
      : null,
    recent: recentEvents(runs, messages),
  };
}

/** The held reach of each factory (see DefinitionService.pendingReach), or of the one with factoryId. */
function pendingReach(
  store: Store,
  factoryId: number | null | undefined,
): InboxReachDto[] {
  return store.repos.factories
    .factories()
    .filter((f) => factoryId == null || f.id === factoryId)
    .flatMap((f) => {
      const held = store.getKv(`reach:${f.id}:pending`);
      return held
        ? [
            {
              factory: f.slug,
              added: (JSON.parse(held) as { added: string[] }).added,
            },
          ]
        : [];
    });
}

/**
 * The factories, every one or the one with factoryId, that their Daily
 * Budget holds while work waits for them: an item with pending events (its
 * next Foreman Turn) or a queued agent run.
 */
function heldByBudget(
  store: Store,
  factoryId: number | null | undefined,
  now: Date,
): InboxBudgetDto[] {
  const waiting = new Set(
    [
      ...store.itemsWithPendingEvents(),
      ...store.queuedRuns().map((run) => run.item_id),
    ].flatMap((itemId) => store.item(itemId)?.factory_id ?? []),
  );
  return store.repos.factories
    .factories()
    .filter(
      (f) => (factoryId == null || f.id === factoryId) && waiting.has(f.id),
    )
    .flatMap((f) => {
      const hold = dailyBudgetHeld(store, f.id, now);
      return hold ? [{ factory: f.slug, ...hold }] : [];
    });
}

/** The kv key that remembers the last proposed rule whose Inbox card was dismissed. */
export const rulesDismissKey = (factoryId: number) =>
  `rules:${factoryId}:dismissed`;

/** The rules news of every factory, or of the one with factoryId. */
function proposedRules(
  store: Store,
  factoryId: number | null | undefined,
): InboxRulesDto[] {
  return store.repos.factories
    .factories()
    .filter((f) => factoryId == null || f.id === factoryId)
    .flatMap((f) => {
      const seen = Number(store.getKv(rulesDismissKey(f.id)) ?? 0);
      const news = store.repos.rules.news(f.id, seen);
      return news ? [{ factory: f.slug, ...news }] : [];
    });
}

/** Pending lessons of every factory, or of the one with factoryId. */
function pendingLessons(
  store: Store,
  factoryId: number | null | undefined,
): InboxLessonDto[] {
  const slugs = new Map(
    store.repos.factories.factories().map((f) => [f.id, f.slug]),
  );
  return store.pendingLearnings().flatMap((l: Learning) => {
    const item = store.item(l.item_id);
    if (!item || (factoryId != null && item.factory_id !== factoryId))
      return [];
    return [
      {
        id: l.id,
        factory: slugs.get(item.factory_id) ?? "",
        itemId: item.id,
        itemTitle: item.title,
        lines: parseOptions(l.lines),
        mistake: l.mistake,
        suggestCheck: l.suggest_check === 1,
        at: l.created_at,
      },
    ];
  });
}

/** Harnesses that need a new login; with factoryId, those whose failed run was that factory's. */
function loginsNeeded(
  store: Store,
  factoryId: number | null | undefined,
): InboxLoginDto[] {
  const slugs = new Map(
    store.repos.factories.factories().map((f) => [f.id, f.slug]),
  );
  return LOGIN_HARNESSES.flatMap((harness) => {
    const failure = loginFailure(store, harness);
    const item = failure && store.item(failure.itemId);
    if (!failure || !item) return [];
    if (factoryId != null && item.factory_id !== factoryId) return [];
    return [{ harness, factory: slugs.get(item.factory_id) ?? "", ...failure }];
  });
}

export const inboxQuery = z.object({
  /** Only the items of the factory with this slug. */
  factory: z.string().trim().min(1).max(200).optional(),
});

/** The open items that need you, of every factory or of the one with factoryId. */
export function readInbox(
  store: Store,
  filter: { factoryId?: number | null } = {},
  now: Date = new Date(),
): InboxDto {
  const slugs = new Map(
    store.repos.factories.factories().map((f) => [f.id, f.slug]),
  );
  const entries = store
    .items({ open: true, factoryId: filter.factoryId ?? undefined })
    .map((item) =>
      inboxEntry(
        item,
        store.runs(item.id),
        store.approvals(item.id),
        store.messages(item.id),
        slugs.get(item.factory_id),
        linksOf(store, item),
      ),
    )
    .filter((entry) => entry !== null)
    .sort((a, b) => b.at.localeCompare(a.at) || b.itemId - a.itemId);
  const reach = pendingReach(store, filter.factoryId);
  const budget = heldByBudget(store, filter.factoryId, now);
  const lessons = pendingLessons(store, filter.factoryId);
  const logins = loginsNeeded(store, filter.factoryId);
  const connectors = connectorsFailing(store, filter.factoryId);
  const rules = proposedRules(store, filter.factoryId);
  const counts = {
    all:
      entries.length +
      reach.length +
      budget.length +
      lessons.length +
      logins.length +
      connectors.length +
      rules.length,
    question: 0,
    spec: 0,
    pr: 0,
    failed: 0,
  };
  for (const entry of entries) counts[entry.kind]++;
  return {
    entries,
    reach,
    budget,
    lessons,
    logins,
    connectors,
    rules,
    counts,
  };
}

/** The sidebar badge: how many open items need you, without building the entries. */
export function inboxCount(store: Store, now: Date = new Date()): number {
  return (
    pendingReach(store, null).length +
    heldByBudget(store, null, now).length +
    store.pendingLearnings().length +
    loginsNeeded(store, null).length +
    connectorsFailing(store, null).length +
    proposedRules(store, null).length +
    store
      .items({ open: true })
      .filter(
        (item) =>
          itemView(
            item,
            store.runs(item.id),
            store.approvals(item.id),
            linksOf(store, item),
          ).needsYou.kind !== "none",
      ).length
  );
}

export const approvalDecision = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("approve"),
    answer: z.string().trim().max(20_000).default(""),
  }),
  z.object({
    decision: z.literal("reject"),
    answer: z
      .string({ error: "Say what should change in the spec." })
      .trim()
      .min(1, "Say what should change in the spec.")
      .max(20_000),
  }),
  z.object({
    decision: z.literal("answer"),
    answer: z
      .string({ error: "Write an answer." })
      .trim()
      .min(1, "Write an answer.")
      .max(20_000),
  }),
]);
export type ApprovalDecision = z.infer<typeof approvalDecision>;

/** Approve a lesson, with the Operator's edited lines, or reject it with an optional reason. */
export const lessonDecision = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("approve"),
    lines: z
      .array(z.string().max(LEARNING_MAX_CHARS * 2))
      .min(1)
      .max(LEARNING_MAX_LINES)
      .optional(),
  }),
  z.object({
    decision: z.literal("reject"),
    reason: z.string().trim().max(2_000).optional(),
  }),
]);
export type LessonDecision = z.infer<typeof lessonDecision>;

/** Edit one approved lesson, join several into one, or, with no lines, remove them. */
export const lessonsChange = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(100),
  lines: z
    .array(z.string().max(LEARNING_MAX_CHARS * 2))
    .max(LEARNING_MAX_LINES),
});
