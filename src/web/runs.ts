import { join } from "node:path";
import { z } from "zod";
import type {
  ConversationTurn,
  Run,
  RunStatus,
  Store,
  TitleRun,
} from "../db.ts";
import { conversationDirs, internalDir } from "../runner/workspace.ts";
import type { AgentType } from "../domain/policy.ts";
import { mcpTool, writesLike } from "../domain/write-tools.ts";
import { checkFollowUp } from "../orchestrator/follow-up.ts";
import { fallbackOf } from "../orchestrator/limit-wait.ts";

export const runsQuery = z.object({
  status: z
    .enum([
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
    ])
    .optional(),
  agent: z.string().trim().min(1).max(200).optional(),
  /** Only the runs of the factory with this slug. */
  factory: z.string().trim().min(1).max(200).optional(),
});
export type RunsQuery = z.infer<typeof runsQuery>;

export interface RunRowDto {
  id: number;
  /** The Work Item it ran for; null for a Conversation Turn. */
  itemId: number | null;
  itemTitle: string | null;
  /** The Conversation a Conversation Turn answered; null for a Work Item's run. */
  conversation: { id: number; title: string } | null;
  /** The slug of the factory the run is billed to. */
  factory: string;
  role: Run["role"] | TitleRun["role"];
  agent: string;
  agentType: AgentType;
  harness: string;
  model: string | null;
  status: RunStatus;
  costUsd: number;
  startedAt: string;
  endedAt: string | null;
  /** Null while the run has not ended; the client derives live duration from startedAt. */
  durationMs: number | null;
}

export interface RunsDto {
  runs: RunRowDto[];
  agents: string[];
  /** True when more runs match than the latest RUNS_LIMIT returned. */
  truncated: boolean;
}

export const RUNS_LIMIT = 200;

/**
 * Read-only projection of runs across items, newest first; no clock in the
 * DTO. Across factories, or of the one with factoryId.
 */
export function readRuns(
  store: Store,
  query: Omit<RunsQuery, "factory"> & { factoryId?: number | null } = {},
): RunsDto {
  const slugs = new Map(
    store.repos.factories.factories().map((f) => [f.id, f.slug]),
  );
  const runs = store.recentRuns({
    ...query,
    factoryId: query.factoryId ?? undefined,
    limit: RUNS_LIMIT + 1,
  });
  return {
    runs: runs.slice(0, RUNS_LIMIT).map((run) => ({
      id: run.id,
      itemId: run.item_id,
      itemTitle: run.item_title,
      conversation:
        run.conversation_id === null
          ? null
          : { id: run.conversation_id, title: run.conversation_title ?? "" },
      factory: slugs.get(run.factory_id) ?? "",
      role: run.role,
      agent: run.agent,
      agentType: run.agent_type,
      harness: run.harness,
      model: run.model,
      status: run.status,
      costUsd: run.cost_usd,
      startedAt: run.started_at,
      endedAt: run.ended_at,
      durationMs:
        run.duration_ms ??
        (run.ended_at && run.status !== "cancelled"
          ? Math.max(0, Date.parse(run.ended_at) - Date.parse(run.started_at))
          : null),
    })),
    agents: store.runAgents(),
    truncated: runs.length > RUNS_LIMIT,
  };
}

export interface RunSummaryDto {
  id: number;
  role: Run["role"] | TitleRun["role"];
  agent: string;
  harness: string;
  model: string | null;
  status: RunStatus;
  costUsd: number;
}

export interface RunDetailDto extends RunSummaryDto {
  /** The Work Item it ran for; null for a Conversation Turn. */
  item: { id: number; title: string } | null;
  /** The Conversation a Conversation Turn answered; null for a Work Item's run. */
  conversation: { id: number; title: string } | null;
  /** The slug of the factory the run is billed to. */
  factory: string;
  agentType: AgentType;
  /** 1 for the first run of this agent on the item, 2 for its first follow-up, … */
  attempt: number;
  sessionId: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  numTurns: number | null;
  runner: string;
  /** Whether the run's runner has a docker image, so it runs in a container. */
  docker: boolean;
  worktree: string;
  logPath: string | null;
  /** The message the run was started with: the foreman's brief or a follow-up. */
  input: string;
  /** The agent's system prompt, when it is still on disk. */
  systemPrompt: string | null;
  /** Whether Nakara kept the output of a verify it ran after this run, served at /runs/:id/verify-log. */
  verifyLog: boolean;
  report: string | null;
  error: string | null;
  /** The run retries the brief of a run that hit a rate or usage limit, on a fallback harness. */
  fallback: {
    runId: number;
    harness: string;
    reason: string;
    resetAt: string | null;
  } | null;
  /** External MCP tools called, with counts; Nakara's own are not listed. */
  /** External MCP tools the run called; `write` when the tool is named for a change (domain/write-tools.ts). */
  tools: { name: string; calls: number; write: boolean }[];
  followUp: {
    allowed: boolean;
    reason: string | null;
    countsAsRevision: boolean;
    revisions: { used: number; max: number };
  };
  otherRuns: RunSummaryDto[];
}

export interface RunContext {
  workDir: string;
  /** The agent's type and runner in the loaded definition; undefined once it was removed. */
  agent: (
    name: string,
  ) => { type: AgentType; runner: string; docker: boolean } | undefined;
  systemPrompt: string | null;
  verifyLog: boolean;
}

const summary = (run: Run | ConversationTurn | TitleRun): RunSummaryDto => ({
  id: run.id,
  role: run.role,
  agent: run.agent,
  harness: run.harness,
  model: run.model,
  status: run.status,
  costUsd: run.cost_usd,
});

/** Read-only projection of one run, its follow-up policy and its siblings. */
export function readRun(
  store: Store,
  id: number,
  context: RunContext,
): RunDetailDto | undefined {
  const found = store.repos.runs.anyRun(id);
  if (!found) return undefined;
  if (found.conversation_id !== null) return readTurn(store, found, context);
  const run = found;
  // biome-ignore lint/style/noNonNullAssertion: A run always belongs to an existing work item.
  const item = store.item(run.item_id)!;
  const runs = store.runs(item.id);
  const agent = run.role === "agent" ? context.agent(run.agent) : undefined;
  const verdict = checkFollowUp(store, run, agent?.type);
  return {
    ...summary(run),
    item: { id: item.id, title: item.title },
    conversation: null,
    factory: store.repos.factories.factoryById(item.factory_id)?.slug ?? "",
    agentType: run.agent_type,
    attempt: runs.filter(
      (r) => r.role === run.role && r.agent === run.agent && r.id <= run.id,
    ).length,
    sessionId: run.session_id,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    durationMs: run.duration_ms,
    numTurns: run.num_turns,
    runner: run.role === "foreman" ? "local" : (agent?.runner ?? "unknown"),
    docker: agent?.docker ?? false,
    worktree: join(context.workDir, `item-${item.id}`),
    logPath: run.log_path,
    input: run.input,
    systemPrompt: context.systemPrompt,
    verifyLog: context.verifyLog,
    report: run.result,
    error: run.error,
    fallback: fallbackOf(store, run.id),
    tools: toolsOf(run),
    followUp: {
      allowed: verdict.ok,
      reason: verdict.ok ? null : verdict.reason,
      countsAsRevision:
        verdict.ok && verdict.next.revisionCount > item.revision_count,
      revisions: {
        used: item.revision_count,
        max: item.max_revisions,
      },
    },
    otherRuns: runs.filter((r) => r.id !== run.id).map(summary),
  };
}

const toolsOf = (run: Run | ConversationTurn | TitleRun) =>
  Object.entries(JSON.parse(run.tools ?? "{}") as Record<string, number>).map(
    ([name, calls]) => ({ name, calls, write: writesLike(mcpTool(name)) }),
  );

/** A Conversation Turn's page: its Conversation in place of a Work Item, its sibling turns, no follow-up. */
function readTurn(
  store: Store,
  turn: ConversationTurn | TitleRun,
  context: RunContext,
): RunDetailDto {
  const conversation = store.repos.conversations.conversation(
    turn.conversation_id,
  );
  const turns = store.repos.runs.conversationTurns(turn.conversation_id);
  return {
    ...summary(turn),
    item: null,
    conversation: {
      id: turn.conversation_id,
      title: conversation?.title ?? "",
    },
    factory: store.repos.factories.factoryById(turn.factory_id)?.slug ?? "",
    agentType: turn.agent_type,
    // A title run (#183) is the Conversation's only one; it is no turn's attempt.
    attempt:
      turn.role === "title"
        ? 1
        : turns.filter(
            (t) => t.factory_id === turn.factory_id && t.id <= turn.id,
          ).length,
    sessionId: turn.session_id,
    startedAt: turn.started_at,
    endedAt: turn.ended_at,
    durationMs: turn.duration_ms,
    numTurns: turn.num_turns,
    runner: "local",
    docker: false,
    worktree: conversationDirs(
      context.workDir,
      turn.conversation_id,
      turn.factory_id,
    ).root,
    logPath: turn.log_path,
    input: turn.input,
    systemPrompt: context.systemPrompt,
    verifyLog: false,
    report: turn.result,
    error: turn.error,
    fallback: null,
    tools: toolsOf(turn),
    followUp: {
      allowed: false,
      reason:
        "A Conversation Turn takes no follow-up: reply in its Conversation.",
      countsAsRevision: false,
      revisions: { used: 0, max: 0 },
    },
    otherRuns: turns.filter((t) => t.id !== turn.id).map(summary),
  };
}

/** The folder whose files the API may serve for a run: its item's or its Conversation's internal one. */
export const runInternalDir = (
  workDir: string,
  run: Run | ConversationTurn | TitleRun,
): string =>
  run.conversation_id === null
    ? internalDir(workDir, run.item_id)
    : conversationDirs(workDir, run.conversation_id, run.factory_id).internal;

/** Where a Conversation Turn's system prompt was written, beside its log folder. */
export const turnSystemPromptPath = (turn: ConversationTurn | TitleRun) =>
  turn.log_path
    ? join(turn.log_path, "..", "..", `turn-${turn.id}.system.md`)
    : null;

/** Where an agent run's system prompt was written, next to its log. */
export const systemPromptPath = (run: Run) =>
  run.role === "agent" && run.log_path
    ? join(run.log_path, "..", "..", `run-${run.id}.system.md`)
    : null;
