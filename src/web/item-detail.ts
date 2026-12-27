import type { ConversationFileDto } from "./conversations.ts";
import { pickOpen } from "../orchestrator/attempts.ts";
import {
  type Approval,
  type ItemEvent,
  type LinkedItem,
  linkLabel,
  type Message,
  type Run,
  type Store,
  type WorkItem,
} from "../db.ts";
import { short } from "../domain/pushed.ts";
import { latestVerify } from "../orchestrator/verify.ts";
import {
  type AgentType,
  GATE_CHECK_LABEL,
  type GateCheck,
  gateCheckMet,
  gateEvidence,
  parseGateChecks,
  type Stage,
} from "../domain/policy.ts";
import type { ReviewVerdict } from "../domain/review.ts";
import {
  AGENT_LOOK,
  type Icon,
  type ItemViewDto,
  itemView,
  linksOf,
  refLabel,
  type Tone,
} from "./items.ts";

export const PROGRESS_STEPS = [
  "intake",
  "triage",
  "planning",
  "spec",
  "building",
  "reviewing",
  "handoff",
  "complete",
] as const;
export type ProgressStepKey = (typeof PROGRESS_STEPS)[number];

export interface ProgressStepDto {
  key: ProgressStepKey;
  label: string;
  state: "done" | "current" | "skipped" | "todo";
  tone: Tone;
}

export interface RunCardDto {
  id: number;
  agent: string;
  /** The agent's type, which picks its avatar colour. */
  agentType: AgentType;
  /** "claude · opus", or the harness alone without a model. */
  harness: string;
  /** "triage · qwen", "spec · claude opus". */
  title: string;
  icon: Icon;
  tone: Tone;
  status: Run["status"];
  /** The card's own line: an error, or a report the agent did not say. */
  summary: string | null;
  costUsd: number;
  startedAt: string;
}

/** A mention the Foreman routed to an agent, as Policy allowed it (#150). */
export interface RoutedDto {
  agent: string;
  action: "dispatch_agent" | "follow_up";
  runs: { used: number; max: number };
  budget: { usedUsd: number; limitUsd: number };
}

/** The routed card a message carries, if its meta holds a well-formed one. */
/** The MCP token a message came through (#242), from its meta. */
function viaOf(meta: string | null): string | undefined {
  if (!meta) return undefined;
  try {
    const via = (JSON.parse(meta) as { via?: unknown }).via;
    return typeof via === "string" ? via : undefined;
  } catch {
    return undefined;
  }
}

function routedOf(meta: string | null): RoutedDto | undefined {
  if (!meta) return undefined;
  try {
    const r = (JSON.parse(meta) as { routed?: RoutedDto }).routed;
    return r && typeof r.agent === "string" && r.runs && r.budget
      ? r
      : undefined;
  } catch {
    return undefined;
  }
}

export type ConversationEntryDto =
  | {
      kind: "message";
      id: number;
      author: Message["author"];
      name: string;
      body: string;
      at: string;
      /** A routed mention's card (#150). */
      routed?: RoutedDto;
      /** The MCP token an Operator's message came through (#242). */
      via?: string;
    }
  | ({
      kind: "run";
      at: string;
      /** A succeeded run's report summary, said by its agent in its own voice. */
      report: string | null;
    } & RunCardDto)
  | {
      kind: "approval";
      id: number;
      approval: Approval["kind"];
      status: Exclude<Approval["status"], "pending">;
      refUrl: string | null;
      refLabel: string | null;
      answer: string | null;
      at: string;
    }
  | ({ kind: "resolved"; id: number; at: string } & ResolvedAskDto);

/** A past Handoff or Paused ask the Operator settled, from the item's events. */
export type ResolvedAskDto =
  | { ask: "handoff"; prUrl: string; prLabel: string }
  | { ask: "budget"; limitUsd: number }
  | { ask: "run-limit"; maxRuns: number };

export type ActionCardDto =
  | {
      kind: "question";
      approvalId: number;
      prompt: string;
      /** Suggested answers the Foreman offered; empty when it offered none. */
      options: string[];
      askedAt: string;
    }
  | {
      kind: "spec";
      approvalId: number;
      prompt: string;
      refUrl: string | null;
      refLabel: string | null;
    }
  | { kind: "live"; run: RunCardDto }
  | {
      kind: "pr";
      prUrl: string;
      prLabel: string;
      reviews: { used: number; max: number };
      revisions: { used: number; max: number };
      /** The checks the factory added to the item's Handoff Gate; empty when it added none. */
      gateChecks: GateCheckDto[];
    }
  | {
      kind: "failed";
      reason: string;
      detail: string | null;
      lastRun: { id: number; agent: string; error: string | null } | null;
    }
  | {
      kind: "complete";
      merged: boolean;
      prUrl: string | null;
      prLabel: string | null;
      costUsd: number;
      runs: number;
      revisions: number;
      reviews: number;
      /** The verdict of the last review that stated one; null without one, as for items reviewed before verdicts were recorded. */
      reviewOutcome: ReviewVerdict | null;
      /** A revision needed verdict that the implement agent revised after; no reviewer re-checked it. */
      revised: boolean;
      durationMs: number;
    }
  | { kind: "cancelled"; at: string }
  | { kind: "none" };

/** One check the item's factory added to its Handoff Gate, and whether its runs meet it. */
export interface GateCheckDto {
  check: GateCheck;
  label: string;
  met: boolean;
}

export interface ItemRunDto {
  id: number;
  name: string;
  model: string;
  status: Run["status"];
  /** Foreman turns are summed into one row. */
  turns: number | null;
  startedAt: string;
  durationMs: number | null;
  costUsd: number;
}

/** What one agent's runs on the item cost, the foreman's turns included. */
export interface AgentCostDto {
  agent: string;
  runs: number;
  costUsd: number;
}

export interface LinkDto {
  label: string;
  url: string;
}

/** An agent of the item's factory, and whether it is at work on this item. */
export interface AgentPresenceDto {
  name: string;
  type: AgentType;
  /** "claude · opus", or the harness alone without a model. */
  harness: string;
  /** Working: a run of it is running on this item; else a mention wakes it. */
  presence: "working" | "wakes on mention";
  /** When its running run on this item started; null when it is not working. */
  since: string | null;
}

/** An agent of the factory's definition, as the agents API lists it. */
export interface PresenceAgent {
  name: string;
  type: string;
  harness: string;
  model: string | null;
}

export interface ItemDetailDto extends ItemViewDto {
  /** The slug of the item's factory. */
  factory: string;
  /** The Conversation it was made from (#145); its factory's slug, null for Home. */
  fromConversation: {
    id: number;
    title: string;
    factory: string | null;
  } | null;
  /** The files it got from its Conversation (#182), at /api/items/:id/files/:file. */
  files: ConversationFileDto[];
  /** Linked Work Items (#148): what it waits for, and what waits for it. */
  links: { waitsFor: LinkedItem[]; waitedBy: LinkedItem[] };
  request: string;
  status: { label: string; tone: Tone };
  progress: ProgressStepDto[];
  conversation: ConversationEntryDto[];
  card: ActionCardDto;
  /** The checks the factory added to the item's Handoff Gate, on top of pushed and CI passing. */
  handoffGate: GateCheckDto[];
  details: {
    source: string;
    repo: string | null;
    automation: string | null;
    requester: string | null;
    createdAt: string;
    issue: LinkDto | null;
    specPr: LinkDto | null;
    pr: (LinkDto & { merged: boolean }) | null;
  };
  counters: {
    reviews: { used: number; max: number };
    revisions: { used: number; max: number };
    /** Best-of-N attempts of the first implement (#23); 1 runs one. */
    attempts: number;
  };
  runs: ItemRunDto[];
  /** What each agent cost, the dearest first; empty while nothing cost. */
  agentCosts: AgentCostDto[];
  /** The factory's agents with their presence on this item, for the mention list. */
  agents: AgentPresenceDto[];
  closed: boolean;
  /** Nakara's latest verify of the PR head (#91); null when none counts now. */
  verify: ItemVerifyDto | null;
  /** The item's Best-of-N attempts (#23); empty when it ran none. */
  attempts: ItemAttemptDto[];
  /** Whether the Operator may pick an attempt now: they all ended, and the picked one has not continued. */
  attemptsPickOpen: boolean;
}

/** One Best-of-N attempt on the Item page (#23). */
export interface ItemAttemptDto {
  attempt: number;
  branch: string;
  status: "running" | "reported" | "out" | "picked" | "discarded";
  /** owner/name, once it pushed. */
  repo: string | null;
  /** The short head of its branch. */
  head: string | null;
  verify: "passed" | "failed" | "error" | null;
  /** Why it is out, or who picked it and why. */
  reason: string | null;
  /** `git diff --shortstat` of its change. */
  diffStat: string | null;
  /** Every run of the attempt, its retries and the picked one's follow-ups included. */
  costUsd: number;
  /** Its latest run, for the link. */
  runId: number | null;
}

export interface ItemVerifyDto {
  status: "passed" | "failed" | "error";
  /** owner/name */
  repo: string;
  /** The short PR head it ran on. */
  head: string;
  /** Read from the PR's own CI, not run by Nakara. */
  ci: boolean;
  /** The command or check that failed. */
  failed: string | null;
  /** Why it could not run. */
  reason: string | null;
  /** The run whose page holds the output. */
  runId: number;
  /** The Operator's re-run is in progress. */
  rerunning: boolean;
}

const STEP_LABEL: Record<ProgressStepKey, string> = {
  intake: "Intake",
  triage: "Triage",
  planning: "Planning",
  spec: "Spec approval",
  building: "Building",
  reviewing: "Reviewing",
  handoff: "Handoff",
  complete: "Complete",
};

const STAGE_TONE: Partial<Record<Stage, Tone>> = {
  building: "building",
  reviewing: "reviewing",
  handoff: "handoff",
};

const NEEDS_YOU_TONE: Record<ItemViewDto["needsYou"]["kind"], Tone> = {
  spec: "attention",
  question: "attention",
  pr: "handoff",
  failed: "bad",
  none: "accent",
};

const SOURCE_LABEL: Record<WorkItem["source"], string> = {
  github: "GitHub issue",
  telegram: "Telegram",
  slack: "Slack",
  schedule: "Schedule",
  manual: "Manual",
  conversation: "Conversation",
  mcp: "MCP",
};

const modelLabel = (run: Run) =>
  run.model ? `${run.harness} ${run.model}` : run.harness;

/** The first prose line of a text, without markdown markers. */
function firstLine(text: string | null, skipHeadings = false): string | null {
  const line = text
    ?.split("\n")
    .filter((l) => !(skipHeadings && /^\s*#/.test(l)))
    .map((l) => l.replace(/^[\s#>*-]+/, "").trim())
    .find(Boolean);
  if (!line) return null;
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** The first prose line of a report or error. */
function summaryOf(run: Run): string | null {
  return firstLine(
    run.status === "failed" || run.status === "interrupted"
      ? (run.error ?? run.result)
      : run.result,
  );
}

/** What a succeeded run's agent says: its report's first sentence line, past any heading. */
function reportOf(run: Run): string | null {
  if (run.status !== "succeeded") return null;
  return firstLine(run.result, true) ?? firstLine(run.result);
}

function runCard(run: Run): RunCardDto {
  return {
    id: run.id,
    agent: run.agent,
    agentType: run.agent_type,
    harness: run.model ? `${run.harness} · ${run.model}` : run.harness,
    title: `${run.agent} · ${modelLabel(run)}`,
    ...AGENT_LOOK[run.agent_type],
    status: run.status,
    summary: summaryOf(run),
    costUsd: run.cost_usd,
    startedAt: run.started_at,
  };
}

function progress(
  item: WorkItem,
  view: ItemViewDto,
  approvals: Approval[],
): ProgressStepDto[] {
  if (item.stage === "cancelled")
    return PROGRESS_STEPS.map((key) =>
      key === "complete"
        ? { key, label: "Cancelled", state: "current", tone: "muted" }
        : { key, label: STEP_LABEL[key], state: "todo", tone: "muted" },
    );
  const awaitingSpec =
    item.spec_state === "awaiting_approval" ||
    approvals.some((a) => a.kind === "spec" && a.status === "pending");
  const current: ProgressStepKey = awaitingSpec ? "spec" : item.stage;
  const at = PROGRESS_STEPS.indexOf(current);
  const hadSpec =
    item.spec_state !== "none" || approvals.some((a) => a.kind === "spec");
  return PROGRESS_STEPS.map((key, index) => {
    const step = { key, label: STEP_LABEL[key] };
    if (item.stage === "complete")
      return { ...step, state: "done", tone: "muted" };
    if (index < at)
      return {
        ...step,
        state: key === "spec" && !hadSpec ? "skipped" : "done",
        tone: "muted",
      };
    if (index > at) return { ...step, state: "todo", tone: "muted" };
    const tone =
      view.needsYou.kind !== "none"
        ? NEEDS_YOU_TONE[view.needsYou.kind]
        : (STAGE_TONE[item.stage] ?? "accent");
    return { ...step, state: "current", tone };
  });
}

function statusOf(
  item: WorkItem,
  view: ItemViewDto,
): { label: string; tone: Tone } {
  if (item.stage === "complete") return { label: "Complete", tone: "handoff" };
  if (item.stage === "cancelled") return { label: "Cancelled", tone: "muted" };
  if (view.needsYou.label)
    return {
      label: view.needsYou.label,
      tone: NEEDS_YOU_TONE[view.needsYou.kind],
    };
  // A Linked Work Item waits for the others, not for you (#148, #46).
  const [waits, ...more] = view.waitsFor;
  if (waits)
    return {
      label: `Waits for ${linkLabel(waits)}${more.length ? ` and ${more.length} more` : ""}`,
      tone: "muted",
    };
  if (item.status === "waiting_human")
    return { label: "Waiting for you", tone: "attention" };
  // Its run waits for a free run slot (#46).
  if (view.agent.queued) return { label: "Queued", tone: "muted" };
  if (view.agent.running) return { label: "Working", tone: "building" };
  return { label: "Active", tone: "accent" };
}

/** The stored JSON array of suggested answers; anything else reads as none. */
function questionOptions(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed)
      ? parsed.filter((o): o is string => typeof o === "string")
      : [];
  } catch {
    return [];
  }
}

/** A merge or a raised limit, as the resolved ask it settled. */
function resolvedAsk(event: ItemEvent): ResolvedAskDto | null {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(event.payload) as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (event.kind) {
    case "pr_merged": {
      const url = typeof payload.prUrl === "string" ? payload.prUrl : null;
      return url
        ? { ask: "handoff", prUrl: url, prLabel: `PR ${refLabel(url)}` }
        : null;
    }
    case "budget_raised": {
      const limit = Number(payload.budgetUsd);
      return Number.isFinite(limit) ? { ask: "budget", limitUsd: limit } : null;
    }
    case "run_limit_raised": {
      const max = Number(payload.maxRuns);
      return Number.isInteger(max) ? { ask: "run-limit", maxRuns: max } : null;
    }
    default:
      return null;
  }
}

function actionCard(
  item: WorkItem,
  view: ItemViewDto,
  runs: Run[],
  approvals: Approval[],
): ActionCardDto {
  const pending = (kind: Approval["kind"]) =>
    approvals.findLast((a) => a.kind === kind && a.status === "pending");
  const agentRuns = runs.filter((r) => r.role === "agent");
  switch (view.actionCard) {
    case "question": {
      const approval = pending("question");
      if (!approval) return { kind: "none" };
      return {
        kind: "question",
        approvalId: approval.id,
        prompt: approval.prompt,
        options: questionOptions(approval.options),
        askedAt: approval.created_at,
      };
    }
    case "spec": {
      const approval = pending("spec");
      if (!approval) return { kind: "none" };
      return {
        kind: "spec",
        approvalId: approval.id,
        prompt: approval.prompt,
        refUrl: approval.ref_url,
        refLabel: approval.ref_url
          ? `Spec ${refLabel(approval.ref_url)}`
          : null,
      };
    }
    case "live": {
      const run = agentRuns.findLast(
        (r) => r.status === "running" || r.status === "queued",
      );
      return run ? { kind: "live", run: runCard(run) } : { kind: "none" };
    }
    case "pr":
      if (!item.pr_url) return { kind: "none" };
      return {
        kind: "pr",
        prUrl: item.pr_url,
        prLabel: `PR ${refLabel(item.pr_url)}`,
        reviews: { used: item.review_count, max: item.max_reviews },
        revisions: { used: item.revision_count, max: item.max_revisions },
        gateChecks: handoffGate(item, runs),
      };
    case "failed": {
      const last = agentRuns.at(-1);
      const failed = last?.status === "failed" ? last : undefined;
      return {
        kind: "failed",
        reason: view.needsYou.label ?? "Run failed",
        // Budget and pause notices are already the foreman's last message.
        detail: failed?.error ?? null,
        lastRun: failed
          ? { id: failed.id, agent: failed.agent, error: failed.error }
          : null,
      };
    }
    case "complete": {
      // A follow-up review that states no verdict keeps the earlier outcome.
      const review = agentRuns.findLast(
        (r) => r.agent_type === "REVIEW" && r.review_verdict !== null,
      );
      return {
        kind: "complete",
        merged: item.pr_merged === 1,
        prUrl: item.pr_url,
        prLabel: item.pr_url ? `PR ${refLabel(item.pr_url)}` : null,
        costUsd: item.cost_usd,
        runs: agentRuns.length,
        revisions: item.revision_count,
        reviews: item.review_count,
        reviewOutcome: review?.review_verdict ?? null,
        revised:
          review?.review_verdict === "revision_needed" &&
          agentRuns.some(
            (r) =>
              r.id > review.id &&
              r.agent_type === "IMPLEMENT" &&
              r.status === "succeeded",
          ),
        durationMs: Math.max(
          0,
          Date.parse(item.updated_at) - Date.parse(item.created_at),
        ),
      };
    }
    case "cancelled":
      return { kind: "cancelled", at: item.updated_at };
    default:
      return { kind: "none" };
  }
}

/** The item's added Handoff Gate checks, met or not by its latest review and verify runs. */
function handoffGate(item: WorkItem, runs: Run[]): GateCheckDto[] {
  const evidence = gateEvidence(runs);
  return parseGateChecks(item.gate_checks).map((check) => ({
    check,
    label: GATE_CHECK_LABEL[check],
    met: gateCheckMet(evidence, check),
  }));
}

/** Each agent's presence on the item: working while a run of it runs here. */
function presence(agents: PresenceAgent[], runs: Run[]): AgentPresenceDto[] {
  const working = new Map<string, Run>();
  for (const run of runs)
    if (run.status === "running" && !working.has(run.agent))
      working.set(run.agent, run);
  const listed = new Set(agents.map((a) => a.name));
  return [
    ...agents.map((agent) => ({
      name: agent.name,
      type: agent.type as AgentType,
      harness: agent.model
        ? `${agent.harness} · ${agent.model}`
        : agent.harness,
    })),
    // A run whose agent left the definition still shows at work.
    ...[...working.values()]
      .filter((run) => !listed.has(run.agent))
      .map((run) => ({
        name: run.agent,
        type: run.agent_type,
        harness: run.model ? `${run.harness} · ${run.model}` : run.harness,
      })),
  ].map((agent) => {
    const run = working.get(agent.name);
    return run
      ? { ...agent, presence: "working", since: run.started_at }
      : { ...agent, presence: "wakes on mention", since: null };
  });
}

function agentCosts(runs: Run[]): AgentCostDto[] {
  const costs = new Map<string, AgentCostDto>();
  for (const { agent, cost_usd } of runs) {
    const cost = costs.get(agent) ?? { agent, runs: 0, costUsd: 0 };
    cost.runs++;
    cost.costUsd += cost_usd;
    costs.set(agent, cost);
  }
  return [...costs.values()]
    .filter((cost) => cost.costUsd > 0)
    .sort((a, b) => b.costUsd - a.costUsd);
}

function runRows(runs: Run[]): ItemRunDto[] {
  const rows: ItemRunDto[] = [];
  const turns = runs.filter((r) => r.role === "foreman");
  const latest = turns.at(-1);
  if (latest)
    rows.push({
      id: latest.id,
      name: latest.agent,
      model: modelLabel(latest),
      status: latest.status,
      turns: turns.length,
      startedAt: turns[0]?.started_at ?? latest.started_at,
      durationMs: null,
      costUsd: turns.reduce((sum, r) => sum + r.cost_usd, 0),
    });
  for (const run of runs)
    if (run.role === "agent")
      rows.push({
        id: run.id,
        name: run.agent,
        model: modelLabel(run),
        status: run.status,
        turns: null,
        startedAt: run.started_at,
        durationMs: run.duration_ms,
        costUsd: run.cost_usd,
      });
  return rows;
}

/**
 * A work item's conversation in time order: the request first, then
 * messages, ended agent runs and resolved approvals. The item page shows it;
 * the Threads feed counts it. `card` is the item's action card, which holds
 * the live run until it ends.
 */
export function itemConversation(
  item: WorkItem,
  runs: Run[],
  approvals: Approval[],
  messages: Message[],
  /** The item's events: merges and raised limits close past asks. */
  events: ItemEvent[] = [],
  card: ActionCardDto = actionCard(
    item,
    itemView(item, runs, approvals),
    runs,
    approvals,
  ),
): ConversationEntryDto[] {
  // The live run is the action card; it joins the history once it ends.
  const live = card.kind === "live" ? card.run.id : null;
  const conversation: ConversationEntryDto[] = [
    // Intake stores the request on the item, not as a message.
    {
      kind: "message",
      id: 0,
      author: "human",
      name: item.requester ?? (item.source === "schedule" ? "Schedule" : "You"),
      body: item.request,
      at: item.created_at,
    },
    ...messages.map(
      (m): ConversationEntryDto => ({
        kind: "message",
        id: m.id,
        author: m.author,
        name: m.author === "factory" ? "Foreman" : (item.requester ?? "You"),
        body: m.body,
        at: m.created_at,
        ...(routedOf(m.meta) && { routed: routedOf(m.meta) }),
        ...(viaOf(m.meta) && { via: viaOf(m.meta) }),
      }),
    ),
    ...runs
      .filter((r) => r.role === "agent" && r.id !== live)
      .map((r): ConversationEntryDto => {
        // The agent says its report once; the card does not repeat it.
        const report = reportOf(r);
        const card = runCard(r);
        return {
          kind: "run",
          at: r.started_at,
          report,
          ...card,
          summary: report ? null : card.summary,
        };
      }),
    // Pending approvals are the action card; resolved ones stay in the history.
    ...approvals.flatMap((a): ConversationEntryDto[] =>
      a.status === "pending"
        ? []
        : [
            {
              kind: "approval",
              id: a.id,
              approval: a.kind,
              status: a.status,
              refUrl: a.ref_url,
              refLabel: a.ref_url ? refLabel(a.ref_url) : null,
              answer: a.answer,
              at: a.resolved_at ?? a.created_at,
            },
          ],
    ),
    ...events.flatMap((e): ConversationEntryDto[] => {
      const ask = resolvedAsk(e);
      return ask
        ? [{ kind: "resolved", id: e.id, at: e.created_at, ...ask }]
        : [];
    }),
  ];
  // Stable: same-instant entries keep messages, runs, approvals, then resolved asks.
  conversation.sort((a, b) => a.at.localeCompare(b.at));
  return conversation;
}

/** Pure detail view of one work item for its page: no clock, no I/O. */
export function itemDetail(
  item: WorkItem,
  runs: Run[],
  approvals: Approval[],
  messages: Message[],
  factory = "",
  events: ItemEvent[] = [],
  /** The factory's agents; any agent running on the item joins them. */
  agents: PresenceAgent[] = [],
  /** The Work Items it waits for (#148, #46). */
  waitsFor: LinkedItem[] = [],
): ItemDetailDto {
  const view = itemView(item, runs, approvals, waitsFor);
  const card = actionCard(item, view, runs, approvals);
  const conversation = itemConversation(
    item,
    runs,
    approvals,
    messages,
    events,
    card,
  );

  // A workflow run's item comes from GitHub too, but its source is no issue.
  const sourceIssue =
    item.source === "github" && /\/issues\/\d+$/.test(item.source_url ?? "")
      ? item.source_url
      : null;
  const issueUrl = item.issue_url ?? sourceIssue;
  const specPr = approvals.findLast((a) => a.kind === "spec" && a.ref_url);
  return {
    factory,
    ...view,
    // readItem names the Conversation; itemDetail sees only the item's rows.
    fromConversation: null,
    links: { waitsFor, waitedBy: [] },
    files: [],
    request: item.request,
    status: statusOf(item, view),
    progress: progress(item, view, approvals),
    conversation,
    card,
    handoffGate: handoffGate(item, runs),
    details: {
      source: SOURCE_LABEL[item.source],
      repo: item.repo,
      automation: item.automation,
      requester: item.requester,
      createdAt: item.created_at,
      issue: issueUrl
        ? { label: `Issue ${refLabel(issueUrl, true)}`, url: issueUrl }
        : null,
      specPr:
        specPr?.ref_url && specPr.ref_url !== item.pr_url
          ? {
              label: `Spec ${refLabel(specPr.ref_url)}`,
              url: specPr.ref_url,
            }
          : null,
      pr: item.pr_url
        ? {
            label: `PR ${refLabel(item.pr_url)}`,
            url: item.pr_url,
            merged: item.pr_merged === 1,
          }
        : null,
    },
    counters: {
      reviews: { used: item.review_count, max: item.max_reviews },
      revisions: { used: item.revision_count, max: item.max_revisions },
      attempts: item.attempts,
    },
    runs: runRows(runs),
    agentCosts: agentCosts(runs),
    agents: presence(agents, runs),
    closed: item.stage === "complete" || item.stage === "cancelled",
    // readItem fills these from the store.
    verify: null,
    attempts: [],
    attemptsPickOpen: false,
  };
}

export function readItem(
  store: Store,
  id: number,
  /** Whether the Operator's re-run of its verify is in progress. */
  rerunning = false,
  /** The agents of the item's factory, for their presence. */
  agents: PresenceAgent[] = [],
): ItemDetailDto | undefined {
  const item = store.item(id);
  if (!item) return undefined;
  const detail = itemDetail(
    item,
    store.runs(id),
    store.approvals(id),
    store.messages(id),
    store.repos.factories.factoryById(item.factory_id)?.slug,
    store.events(id),
    agents,
    linksOf(store, item),
  );
  const v = latestVerify(store, id);
  const from =
    item.conversation_id === null
      ? undefined
      : store.repos.conversations.conversation(item.conversation_id);
  return {
    ...detail,
    links: store.repos.items.links(id),
    files: store.repos.conversationFiles.ofItem(id).map((f) => ({
      id: f.file_id,
      name: f.name,
      kind: f.kind,
      mime: f.mime,
      bytes: f.bytes,
    })),
    fromConversation: from
      ? {
          id: from.id,
          title: from.title,
          factory:
            from.factory_id === null
              ? null
              : (store.repos.factories.factoryById(from.factory_id)?.slug ??
                null),
        }
      : null,
    verify:
      v && item.pr_url && !item.pr_merged
        ? {
            status: v.status,
            repo: v.repo,
            head: short(v.head),
            ci: v.source === "ci",
            failed: v.failed ?? null,
            reason: v.reason ?? null,
            runId: v.runId,
            rerunning,
          }
        : null,
    attempts: attemptRows(store, id),
    attemptsPickOpen: pickOpen(store, id),
  };
}

function attemptRows(store: Store, itemId: number): ItemAttemptDto[] {
  const runs = store.runs(itemId);
  return store.repos.attempts.of(itemId).map((a) => {
    const own = runs.filter((r) => r.attempt === a.attempt);
    let verify: ItemAttemptDto["verify"] = null;
    try {
      verify = a.verify
        ? (JSON.parse(a.verify) as { status: ItemAttemptDto["verify"] }).status
        : null;
    } catch {
      verify = null;
    }
    return {
      attempt: a.attempt,
      branch: a.branch,
      status: a.status,
      repo: a.repo,
      head: a.head ? short(a.head) : null,
      verify,
      reason: a.reason,
      diffStat: a.diff_stat,
      costUsd: own.reduce((sum, r) => sum + r.cost_usd, 0),
      runId: own.at(-1)?.id ?? null,
    };
  });
}
