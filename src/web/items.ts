import { LIMIT_HIT } from "../harness/limits.ts";
import {
  type Approval,
  linkClosed,
  type LinkedItem,
  type Run,
  type Store,
  type WorkItem,
} from "../db.ts";
import { type Learning, uncheckedKey } from "../db/learnings.ts";
import {
  LEARNINGS_CAP,
  LEARNINGS_MAX_CHARS,
  learningChars,
  looseLearnings,
} from "../definition/write.ts";
import { type AgentType, budgetLow, type Stage } from "../domain/policy.ts";

export const STAGE_GROUPS = [
  "triage",
  "planning",
  "building",
  "reviewing",
  "handoff",
  "complete",
] as const;
export type StageGroup = (typeof STAGE_GROUPS)[number];

/** Theme token families; the client maps each to its token utilities. */
export type Tone =
  | "muted"
  | "accent"
  | "attention"
  | "building"
  | "reviewing"
  | "handoff"
  | "bad";
export type Icon =
  | "sparkles"
  | "scan-search"
  | "file-text"
  | "code-xml"
  | "git-pull-request"
  | "check"
  | "bot"
  | "github"
  | "send"
  | "clock"
  | "plug"
  | "user";

export type NeedsYouKind = "spec" | "question" | "pr" | "failed" | "none";
export type ActionCardKind =
  | "spec"
  | "question"
  | "failed"
  | "pr"
  | "live"
  | "complete"
  | "cancelled"
  | "none";

export interface ChipDto {
  kind: "source" | "spec_pr" | "pr" | "edited";
  label: string;
  icon: Icon;
  url: string | null;
}

export interface ItemViewDto {
  id: number;
  title: string;
  stage: Stage;
  group: StageGroup;
  source: WorkItem["source"];
  agent: {
    name: string;
    type: AgentType;
    icon: Icon;
    tone: Tone;
    /** A run of it is running or queued. */
    running: boolean;
    /** Its run waits for a free run slot: none of the item's is running (#46). */
    queued: boolean;
  };
  needsYou: { kind: NeedsYouKind; label: string | null };
  /** The Work Items it waits for that have not merged (#148, #46), by id. */
  waitsFor: { id: number; factory: string | null; closed: boolean }[];
  actionCard: ActionCardKind;
  chips: ChipDto[];
  /** Someone without write access changed the request after the label was applied. */
  requestEdited: boolean;
  budget: {
    usedUsd: number;
    limitUsd: number;
    ratio: number;
    exhausted: boolean;
    /** Close to the limit, not at it: time to raise it. */
    low: boolean;
  };
  /** Runs started of the item's limit: foreman turns and agent runs, failed ones included. */
  runLimit: { used: number; max: number; exhausted: boolean };
  updatedAt: string;
  /** When it closed (#183): its last update once complete or cancelled; null while open. */
  closedAt: string | null;
}

const GROUP: Record<Stage, StageGroup> = {
  intake: "triage",
  triage: "triage",
  planning: "planning",
  building: "building",
  reviewing: "reviewing",
  handoff: "handoff",
  complete: "complete",
  cancelled: "complete",
};

export const AGENT_LOOK: Record<AgentType, { icon: Icon; tone: Tone }> = {
  FOREMAN: { icon: "sparkles", tone: "accent" },
  TRIAGE: { icon: "scan-search", tone: "muted" },
  SPEC: { icon: "file-text", tone: "attention" },
  IMPLEMENT: { icon: "code-xml", tone: "building" },
  REVIEW: { icon: "git-pull-request", tone: "reviewing" },
  VERIFY: { icon: "check", tone: "handoff" },
  CUSTOM: { icon: "bot", tone: "muted" },
  REFLECT: { icon: "sparkles", tone: "muted" },
  SCORE: { icon: "check", tone: "muted" },
  PICK: { icon: "git-pull-request", tone: "reviewing" },
};

const NEEDS_YOU_LABEL: Record<Exclude<NeedsYouKind, "none">, string> = {
  spec: "Spec needs approval",
  question: "Asked you a question",
  pr: "Ready to merge",
  failed: "Run failed",
};

const isActive = (run: Run) =>
  run.status === "running" || run.status === "queued";

/** "owner/repo/pull/12" → "#12"; issues keep the repo name: "repo#5". */
export function refLabel(url: string, withRepo = false): string {
  const match = /github\.com\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)/.exec(url);
  if (!match) return url;
  return withRepo ? `${match[1]}#${match[2]}` : `#${match[2]}`;
}

function sourceChip(item: WorkItem): ChipDto {
  switch (item.source) {
    case "github": {
      const url = item.source_url ?? item.issue_url;
      return {
        kind: "source",
        label: url ? refLabel(url, true) : (item.repo ?? "GitHub"),
        icon: "github",
        url,
      };
    }
    case "telegram":
      return { kind: "source", label: "Telegram", icon: "send", url: null };
    case "slack":
      return { kind: "source", label: "Slack", icon: "send", url: null };
    case "mcp":
      return {
        kind: "source",
        // mcp:<token name>:<nonce> (#242).
        label: item.source_ref?.replace(/^mcp:|:[^:]*$/g, "") || "MCP",
        icon: "plug",
        url: null,
      };
    case "schedule":
      return {
        kind: "source",
        label: item.automation ?? "Schedule",
        icon: "clock",
        url: null,
      };
    default:
      return { kind: "source", label: "Manual", icon: "user", url: null };
  }
}

/** The needs-you label of an item that waits for a rate or usage limit to reset. */
export const LIMIT_WAITING = "Waiting for a usage limit";

/** The needs-you label of an item that used its runs. */
export const RUN_LIMIT_REACHED = "Run limit reached";

/** The needs-you label of a Linked Work Item when one it waits for closed without merging. */
export const LINK_CLOSED = "Linked Work Item closed";

/**
 * Pure view of one work item: no clock, no I/O. Runs and approvals in id
 * order; `links` are the Work Items it waits for (#148, #46).
 */
export function itemView(
  item: WorkItem,
  runs: Run[],
  approvals: Approval[],
  links: readonly LinkedItem[] = [],
): ItemViewDto {
  const closed = item.stage === "complete" || item.stage === "cancelled";
  const pending = approvals.filter((a) => a.status === "pending");
  const agentRuns = runs.filter((r) => r.role === "agent");
  const active = closed
    ? undefined
    : (agentRuns.findLast(isActive) ?? runs.findLast(isActive));
  const shown = active ?? agentRuns.at(-1);
  const agentType = shown?.agent_type ?? "FOREMAN";
  const exhausted = item.cost_usd >= item.budget_usd;
  // Merging a handed-off PR spends nothing, so the budget does not block it.
  const runsExhausted = item.run_count >= item.max_runs;
  const blocked = exhausted && item.stage !== "handoff";
  // Merging needs no run either.
  const runBlocked = runsExhausted && item.stage !== "handoff";
  const lastFailed = !active && agentRuns.at(-1)?.status === "failed";
  // Paused by its last run's limit: it resumes on its own (limit-wait.ts).
  const limited =
    item.status === "paused" &&
    Boolean(runs.at(-1)?.error?.includes(` ${LIMIT_HIT}: `));

  // Still waiting: these have not merged (#148, #46).
  const waits = closed ? [] : links.filter((l) => !l.merged);
  const stuck = waits.some(linkClosed);
  let needsYou: NeedsYouKind = "none";
  let failure: string | null = null;
  if (!closed) {
    if (pending.some((a) => a.kind === "spec")) needsYou = "spec";
    else if (stuck) {
      // Only the Operator lets it go on without, or cancels it.
      needsYou = "failed";
      failure = LINK_CLOSED;
    } else if (pending.some((a) => a.kind === "question"))
      needsYou = "question";
    else if (blocked || runBlocked || item.status === "paused" || lastFailed) {
      needsYou = "failed";
      failure = blocked
        ? "Budget exhausted"
        : runBlocked
          ? RUN_LIMIT_REACHED
          : limited
            ? LIMIT_WAITING
            : lastFailed
              ? "Run failed"
              : "Paused";
    } else if (item.stage === "handoff") needsYou = "pr";
  }

  const chips: ChipDto[] = [];
  const specPr = approvals.findLast((a) => a.kind === "spec" && a.ref_url);
  if (specPr?.ref_url && specPr.ref_url !== item.pr_url)
    chips.push({
      kind: "spec_pr",
      label: `Spec ${refLabel(specPr.ref_url, false)}`,
      icon: "file-text",
      url: specPr.ref_url,
    });
  if (item.pr_url && needsYou !== "pr")
    chips.push({
      kind: "pr",
      label: `PR ${refLabel(item.pr_url, false)}`,
      icon: "git-pull-request",
      url: item.pr_url,
    });
  chips.push(sourceChip(item));
  if (item.request_edited)
    chips.push({
      kind: "edited",
      label: "Request changed after labelling",
      icon: "user",
      url: null,
    });

  return {
    id: item.id,
    title: item.title,
    stage: item.stage,
    group: GROUP[item.stage],
    source: item.source,
    agent: {
      name: shown?.agent ?? "foreman",
      type: agentType,
      ...AGENT_LOOK[agentType],
      running: Boolean(active),
      queued: Boolean(active) && !runs.some((r) => r.status === "running"),
    },
    needsYou: {
      kind: needsYou,
      label:
        needsYou === "none" ? null : (failure ?? NEEDS_YOU_LABEL[needsYou]),
    },
    waitsFor: waits.map((l) => ({
      id: l.id,
      factory: l.factory,
      closed: linkClosed(l),
    })),
    actionCard: closed
      ? (item.stage as "complete" | "cancelled")
      : stuck
        ? // The waiting note on the item page asks the Operator (#148).
          "none"
        : needsYou !== "none"
          ? needsYou
          : active?.role === "agent"
            ? "live"
            : "none",
    chips,
    requestEdited: item.request_edited === 1,
    budget: {
      usedUsd: item.cost_usd,
      limitUsd: item.budget_usd,
      ratio:
        item.budget_usd > 0 ? Math.min(1, item.cost_usd / item.budget_usd) : 1,
      exhausted,
      low: budgetLow({ costUsd: item.cost_usd, budgetUsd: item.budget_usd }),
    },
    runLimit: {
      used: item.run_count,
      max: item.max_runs,
      exhausted: runsExhausted,
    },
    updatedAt: item.updated_at,
    closedAt: GROUP[item.stage] === "complete" ? item.updated_at : null,
  };
}

const GROUP_LABEL: Record<StageGroup, string> = {
  triage: "Triage",
  planning: "Planning",
  building: "Building",
  reviewing: "Reviewing",
  handoff: "Handoff",
  complete: "Complete",
};

/** One-line state for notifications: "Needs you · spec", "Handoff · PR #14". */
export function stateLabel(item: WorkItem, view: ItemViewDto): string {
  const kind = view.needsYou.kind;
  if (kind !== "none" && kind !== "pr") return `Needs you · ${kind}`;
  const stage =
    item.stage === "cancelled" ? "Cancelled" : GROUP_LABEL[view.group];
  return item.pr_url ? `${stage} · PR ${refLabel(item.pr_url)}` : stage;
}

export interface ActivityDto {
  /** Every open item, plus the most recently updated closed ones. */
  items: ItemViewDto[];
  summary: { open: number; needsYou: number; costUsd: number };
  /** Closed work only; a rate is null until there is something to divide by. */
  outcomes: OutcomesDto;
  /** Approved lessons and how often their mistake came back (T4). */
  lessons: LessonDto[];
  /** Corrections no reflect run checked: recurrences among them went uncounted. */
  uncheckedCorrections: number;
  /** Each scorer's judgments of sampled agent reports (#75). */
  scores: ScorerDto[];
}

export interface ScorerDto {
  scorer: string;
  /** Sampled runs, judged or not. */
  sampled: number;
  scored: number;
  /** Judgments that ended without a valid label. */
  failed: number;
  passed: number;
  /** passed ÷ scored; null until one was judged. */
  passRate: number | null;
  meanScore: number | null;
  /**
   * The pass rate split by items with and without Best-of-N attempts (#23);
   * null until an item with attempts was judged. Attempts are judged only
   * once picked, so a losing attempt does not count.
   */
  split: {
    single: { scored: number; passed: number; passRate: number | null };
    bestOfN: { scored: number; passed: number; passRate: number | null };
  } | null;
}

export interface LessonDto {
  id: number;
  lines: string[];
  mistake: string;
  recurrences: number;
  approvedAt: string | null;
}

/** A factory's Lessons page: what its agents follow, and the room left. */
export interface LessonsDto {
  lessons: (LessonDto & { itemId: number; suggestCheck: boolean })[];
  /** Lines of the learnings skill that no lesson here holds: written by hand. */
  loose: string[];
  /** Lessons and loose lines, of at most `cap`. */
  used: number;
  cap: number;
  /** Characters of all of them together, of at most `maxChars`. */
  chars: number;
  maxChars: number;
}

export interface OutcomesDto extends OutcomeSide {
  /**
   * The same outcomes for closed items that ran one implement and those that
   * ran Best-of-N attempts (#23); null until an item with attempts closed.
   */
  split: { single: OutcomeSide; bestOfN: OutcomeSide } | null;
}

export interface OutcomeSide {
  /** Closed items. */
  items: number;
  /** Closed items that opened a pull request. */
  prs: number;
  merged: number;
  closedUnmerged: number;
  revisionsPerItem: number | null;
  /** Every closed item's cost over the merged PRs. */
  costPerMergedPrUsd: number | null;
  /** Request to last merge. */
  medianCycleHours: number | null;
}

function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  // biome-ignore lint/style/noNonNullAssertion: mid is in range.
  if (sorted.length % 2) return sorted[mid]!;
  // biome-ignore lint/style/noNonNullAssertion: mid - 1 and mid are in range.
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function readOutcomes(store: Store, factoryId?: number): OutcomesDto {
  const bestOfN = side(store.outcomes(factoryId, true));
  return {
    ...side(store.outcomes(factoryId)),
    split: bestOfN.items
      ? { single: side(store.outcomes(factoryId, false)), bestOfN }
      : null,
  };
}

function side(o: ReturnType<Store["outcomes"]>): OutcomeSide {
  return {
    items: o.items,
    prs: o.prs,
    merged: o.merged,
    closedUnmerged: o.prs - o.merged,
    revisionsPerItem: o.prs ? o.revisions / o.prs : null,
    costPerMergedPrUsd: o.merged ? o.costUsd / o.merged : null,
    medianCycleHours: median(o.cycleHours),
  };
}

export function readScores(store: Store, factoryId?: number): ScorerDto[] {
  const scores = store.repos.scores;
  const of = (rows: ReturnType<typeof scores.totals>, scorer: string) => {
    const t = rows.find((r) => r.scorer === scorer);
    const scored = t?.scored ?? 0;
    const passed = t?.passed ?? 0;
    return { scored, passed, passRate: scored ? passed / scored : null };
  };
  const bestOfN = scores.totals(factoryId, true);
  const single = bestOfN.length ? scores.totals(factoryId, false) : [];
  return scores.totals(factoryId).map((t) => {
    const b = of(bestOfN, t.scorer);
    return {
      ...t,
      passRate: t.scored ? t.passed / t.scored : null,
      split: b.scored ? { single: of(single, t.scorer), bestOfN: b } : null,
    };
  });
}

/** One Work Item's view, with more fields from what was read for it. */
export function viewOf<T extends object>(
  store: Store,
  item: WorkItem,
  extend: (item: WorkItem, runs: Run[], approvals: Approval[]) => T,
): ItemViewDto & T {
  const runs = store.runs(item.id);
  const approvals = store.approvals(item.id);
  return {
    ...itemView(item, runs, approvals, linksOf(store, item)),
    ...extend(item, runs, approvals),
  };
}

/** Closed items are history; only the latest are listed. */
export const CLOSED_LIMIT = 200;

/** The items of the factory with factoryId, or of every factory when omitted. */
export function readActivity<T extends object = Record<never, never>>(
  store: Store,
  factoryId?: number,
  /** More fields per item, from what was read for its view. */
  extend: (item: WorkItem, runs: Run[], approvals: Approval[]) => T = () =>
    ({}) as T,
): Omit<ActivityDto, "items"> & { items: (ItemViewDto & T)[] } {
  const view = (item: WorkItem) => viewOf(store, item, extend);
  const open = store.items({ open: true, factoryId }).map(view);
  return {
    items: [...open, ...store.closedItems(CLOSED_LIMIT, factoryId).map(view)],
    summary: {
      open: open.length,
      needsYou: open.filter((item) => item.needsYou.kind !== "none").length,
      costUsd: store.totalCost(factoryId),
    },
    outcomes: readOutcomes(store, factoryId),
    scores: readScores(store, factoryId),
    lessons: store.approvedLearnings(factoryId).map(lessonDto),
    uncheckedCorrections: store.repos.factories
      .factories()
      .filter((f) => factoryId === undefined || f.id === factoryId)
      .reduce(
        (sum, f) => sum + Number(store.getKv(uncheckedKey(f.id)) ?? 0),
        0,
      ),
  };
}

const lessonDto = (l: Learning): LessonDto => ({
  id: l.id,
  lines: JSON.parse(l.lines) as string[],
  mistake: l.mistake,
  recurrences: l.recurrences,
  approvedAt: l.resolved_at,
});

/** `held` are the lines of the factory's learnings skill. */
export function readLessons(
  store: Pick<Store, "approvedLearnings">,
  factoryId: number,
  held: string[],
): LessonsDto {
  const lessons = store.approvedLearnings(factoryId).map((l) => ({
    ...lessonDto(l),
    itemId: l.item_id,
    suggestCheck: l.suggest_check === 1,
  }));
  const loose = looseLearnings(
    held,
    lessons.map((l) => l.lines),
  );
  return {
    lessons,
    loose,
    used: lessons.length + loose.length,
    cap: LEARNINGS_CAP,
    chars: learningChars(held),
    maxChars: LEARNINGS_MAX_CHARS,
  };
}

/** The Work Items an open `item` waits for (#148, #46); a closed one shows none. */
export const linksOf = (
  store: Pick<Store, "repos">,
  item: Pick<WorkItem, "id" | "stage">,
): LinkedItem[] =>
  item.stage === "complete" || item.stage === "cancelled"
    ? []
    : store.repos.items.waitsFor(item.id);
