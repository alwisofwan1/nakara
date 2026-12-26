import type { DatabaseSync } from "node:sqlite";

import type { AgentType } from "../domain/policy.ts";
import type { ReviewVerdict } from "../domain/review.ts";
import type { RepoSnapshot } from "../runner/snapshot.ts";
import type { ItemRepository } from "./items.ts";
import type { Notifier } from "./notifier.ts";
import { now, Repository, transaction } from "./repository.ts";

export type RunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  /** Cut short by a restart; a queued run continues it in its session. */
  | "interrupted";
/** The columns every Run has, whoever owns it. */
interface RunFields {
  id: number;
  /** The Factory the Run is billed to (its Daily Budget). */
  factory_id: number;
  /** `title`: the short run that titles a Conversation after its first answer (#183). */
  role: "foreman" | "agent" | "title";
  agent: string;
  agent_type: AgentType;
  harness: string;
  model: string | null;
  session_id: string | null;
  status: RunStatus;
  input: string;
  result: string | null;
  error: string | null;
  cost_usd: number;
  num_turns: number | null;
  duration_ms: number | null;
  log_path: string | null;
  started_at: string;
  ended_at: string | null;
  /** The Nakara instance that started the run; null while queued. */
  instance_id: string | null;
  /** JSON RepoSnapshot[] of the run's worktrees; null when none was recorded. */
  snapshots: string | null;
  /** The verdict a succeeded review run reported; null for other runs, and runs that predate verdicts. */
  review_verdict: ReviewVerdict | null;
  /** JSON {tool: calls} of the external MCP tools the run called; null when none. */
  tools: string | null;
  /** 1 for a dispatched review run, which used up one of its item's reviews; it gives it back when it ends without a verdict. */
  counts_review: number;
  /** Which of its item's Best-of-N attempts the run works on (#23); null for any other run. */
  attempt: number | null;
}

/**
 * A Run of a Work Item: a Foreman Turn or an Agent Run. Every query of this
 * repository that returns `Run` reads only these; Conversation Turns share
 * the table (migration 027) and have their own reads below.
 */
export interface Run extends RunFields {
  item_id: number;
  conversation_id: null;
  role: "foreman" | "agent";
}

/** A Run in which a Foreman answers a Conversation (ADR 0007). */
export interface ConversationTurn extends RunFields {
  item_id: null;
  conversation_id: number;
  role: "foreman";
}

/** The run that titles a Conversation after its first answer (#183). */
export interface TitleRun extends RunFields {
  item_id: null;
  conversation_id: number;
  role: "title";
}

/** The columns the scheduler reads of a Conversation Turn. */
export type ScheduledTurn = Pick<
  ConversationTurn,
  "id" | "conversation_id" | "factory_id" | "session_id"
>;

const SCHEDULED_TURN = "id, conversation_id, factory_id, session_id";

/** Keeps a query to Conversation Turns: a title run shares their Conversation, not their reads. */
const TURN = "conversation_id IS NOT NULL AND role = 'foreman'";

/** Keeps a query to the Runs of Work Items. */
const ITEM_RUN = "item_id IS NOT NULL";

/** The columns the scheduler reads; not the large input and result. */
export type ScheduledRun = Pick<
  Run,
  | "id"
  | "item_id"
  | "role"
  | "agent"
  | "session_id"
  | "cost_usd"
  | "num_turns"
  | "log_path"
>;
const SCHEDULED_RUN =
  "id, item_id, role, agent, session_id, cost_usd, num_turns, log_path";

/** The input of the follow-up that resumes an interrupted agent run. */
export const RESUME_INPUT =
  "Nakara restarted while you were working, and your run was interrupted. Continue the task where you left off; the workspace still has the work you already did.";

/** Reads and writes the runs table, and ends the runs Nakara cut short. */
export class RunRepository extends Repository {
  /** The id of this process; the runs it starts carry it. */
  private readonly instanceId: string;
  /** Interrupting a run charges its work item. */
  private readonly workItems: ItemRepository;

  constructor(
    db: DatabaseSync,
    notifier: Notifier,
    instanceId: string,
    workItems: ItemRepository,
  ) {
    super(db, notifier);
    this.instanceId = instanceId;
    this.workItems = workItems;
  }

  /** Runs changed: the status bar, the item lists, and the run lists. */
  private changed(): void {
    this.notifier.notify({ type: "status", id: "global" });
    this.notifier.notify({ type: "items", id: "global" });
    this.notifier.notify({ type: "runs", id: "global" });
  }

  private runChanged(id: number): void {
    this.notifier.notify({ type: "run", id: String(id) });
  }

  /**
   * What the factory's Runs that ended at or after `since` (ISO time) cost,
   * failed ones and Conversation Turns included (the Daily Budget).
   */
  spentSince(factoryId: number, since: string): number {
    return (
      this.get<{ spent: number | null }>(
        `SELECT (SELECT TOTAL(cost_usd) FROM runs WHERE factory_id = ?1 AND ended_at >= ?2)
              + (SELECT TOTAL(cost_usd) FROM rules_checks WHERE factory_id = ?1 AND ended_at >= ?2) AS spent`,
        factoryId,
        since,
      )?.spent ?? 0
    );
  }

  /** Agent runs are created queued and started when capacity allows; foreman turns start running. */
  createRun(
    input: Pick<
      Run,
      | "item_id"
      | "role"
      | "agent"
      | "agent_type"
      | "harness"
      | "model"
      | "input"
      | "session_id"
      | "status"
    > &
      Partial<Pick<Run, "counts_review" | "attempt">>,
  ): Run {
    // A Work Item's Runs are billed to its Factory; items never move.
    const id = this.run(
      `INSERT INTO runs (item_id, factory_id, role, agent, agent_type, harness, model, session_id, status, input, started_at, instance_id, counts_review, attempt)
       VALUES (?, (SELECT factory_id FROM work_items WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.item_id,
      input.item_id,
      input.role,
      input.agent,
      input.agent_type,
      input.harness,
      input.model,
      input.session_id,
      input.status,
      input.input,
      now(),
      input.status === "running" ? this.instanceId : null,
      input.counts_review ?? 0,
      input.attempt ?? null,
    );
    // Every run counts toward the item's run limit, however it ends, except
    // a reflect or score run: Nakara starts it, so it must not use up the item's work.
    if (input.agent_type !== "REFLECT" && input.agent_type !== "SCORE")
      this.workItems.countRun(input.item_id);
    this.changed();
    this.runChanged(id);
    // biome-ignore lint/style/noNonNullAssertion: The synchronous insert or aggregate query guarantees a row; preserve the existing runtime behavior.
    return this.runById(id)!;
  }

  /**
   * A Conversation Turn: a Foreman Turn without a Work Item, billed to the
   * Foreman's Factory. It counts toward no item's run limit; it is created
   * queued and started like any Run.
   */
  createConversationTurn(
    input: Pick<
      ConversationTurn,
      | "conversation_id"
      | "factory_id"
      | "agent"
      | "harness"
      | "model"
      | "input"
      | "session_id"
    >,
  ): ConversationTurn {
    const id = this.run(
      `INSERT INTO runs (conversation_id, factory_id, role, agent, agent_type, harness, model, session_id, status, input, started_at)
       VALUES (?, ?, 'foreman', ?, 'FOREMAN', ?, ?, ?, 'queued', ?, ?)`,
      input.conversation_id,
      input.factory_id,
      input.agent,
      input.harness,
      input.model,
      input.session_id,
      input.input,
      now(),
    );
    this.changed();
    this.runChanged(id);
    // biome-ignore lint/style/noNonNullAssertion: Inserted just above.
    return this.conversationTurn(id)!;
  }

  /**
   * The run that titles a Conversation (#183): billed to the answering
   * Foreman's Factory like a turn, running from the start, and never a turn
   * (TURN keeps it out of every read of Conversation Turns).
   */
  createTitleRun(
    input: Pick<
      TitleRun,
      | "conversation_id"
      | "factory_id"
      | "agent"
      | "harness"
      | "model"
      | "input"
      | "log_path"
    >,
  ): TitleRun {
    const id = this.run(
      `INSERT INTO runs (conversation_id, factory_id, role, agent, agent_type, harness, model, status, input, log_path, started_at, instance_id)
       VALUES (?, ?, 'title', ?, 'FOREMAN', ?, ?, 'running', ?, ?, ?, ?)`,
      input.conversation_id,
      input.factory_id,
      input.agent,
      input.harness,
      input.model,
      input.input,
      input.log_path,
      now(),
      this.instanceId,
    );
    this.changed();
    this.runChanged(id);
    // biome-ignore lint/style/noNonNullAssertion: Inserted just above.
    return this.get<TitleRun>("SELECT * FROM runs WHERE id = ?", id)!;
  }

  /** The title runs of a Conversation, in order. */
  titleRuns(conversationId: number): TitleRun[] {
    return this.all<TitleRun>(
      "SELECT * FROM runs WHERE conversation_id = ? AND role = 'title' ORDER BY id",
      conversationId,
    );
  }

  conversationTurn(id: number): ConversationTurn | undefined {
    return this.get<ConversationTurn>(
      `SELECT * FROM runs WHERE id = ? AND ${TURN}`,
      id,
    );
  }

  /** A Conversation's turns in order. */
  conversationTurns(conversationId: number): ConversationTurn[] {
    return this.all<ConversationTurn>(
      `SELECT * FROM runs WHERE conversation_id = ? AND ${TURN} ORDER BY id`,
      conversationId,
    );
  }

  /** Conversation Turns waiting to start, oldest first. */
  queuedConversationTurns(): ScheduledTurn[] {
    return this.all<ScheduledTurn>(
      `SELECT ${SCHEDULED_TURN} FROM runs WHERE ${TURN} AND status = 'queued' ORDER BY id`,
    );
  }

  /** Conversation Turns running now. */
  runningConversationTurns(): ScheduledTurn[] {
    return this.all<ScheduledTurn>(
      `SELECT ${SCHEDULED_TURN} FROM runs WHERE ${TURN} AND status = 'running' ORDER BY id`,
    );
  }

  /** A Run of either kind, for what works on any Run (Stop, its log). */
  anyRun(id: number): Run | ConversationTurn | TitleRun | undefined {
    return this.get<Run | ConversationTurn | TitleRun>(
      "SELECT * FROM runs WHERE id = ?",
      id,
    );
  }

  /** The latest session of a Factory's Foreman in a Conversation, to resume it. */
  latestConversationSession(
    conversationId: number,
    factoryId: number,
  ): string | undefined {
    return this.get<{ session_id: string }>(
      `SELECT session_id FROM runs WHERE conversation_id = ? AND factory_id = ? AND ${TURN} AND session_id IS NOT NULL ORDER BY id DESC LIMIT 1`,
      conversationId,
      factoryId,
    )?.session_id;
  }

  /** Of these harness sessions, those a run outside `conversationId`, or an item's foreman, still names. */
  sessionsInUse(ids: readonly string[], conversationId = 0): Set<string> {
    if (!ids.length) return new Set();
    return new Set(
      this.all<{ session: string }>(
        `WITH asked AS (SELECT value FROM json_each(?))
         SELECT session_id AS session FROM runs
         WHERE session_id IN asked AND conversation_id IS NOT ?
         UNION SELECT foreman_session FROM work_items WHERE foreman_session IN asked`,
        JSON.stringify(ids),
        conversationId,
      ).map((r) => r.session),
    );
  }

  /** Point an item's run logs under `from` at the same files under `to`, once its internal files moved. */
  moveRunLogs(itemId: number, from: string, to: string): void {
    this.run(
      "UPDATE runs SET log_path = ? || substr(log_path, ?) WHERE item_id = ? AND substr(log_path, 1, ?) = ?",
      to,
      from.length + 1,
      itemId,
      from.length,
      from,
    );
    this.changed();
  }

  markRunStarted(id: number, logPath: string): void {
    this.run(
      "UPDATE runs SET status = 'running', log_path = ?, started_at = ?, instance_id = ? WHERE id = ?",
      logPath,
      now(),
      this.instanceId,
      id,
    );
    this.changed();
    this.runChanged(id);
  }

  /** Record the harness session as soon as it is known, so a running agent can be followed up. */
  setRunSession(id: number, sessionId: string): void {
    this.run("UPDATE runs SET session_id = ? WHERE id = ?", sessionId, id);
    this.changed();
    this.runChanged(id);
  }

  /** The total claude reported for the run's whole session, the runs before it included. */
  setSessionCost(id: number, usd: number): void {
    this.run("UPDATE runs SET session_cost_usd = ? WHERE id = ?", usd, id);
  }

  /** The last total claude reported for a session: what a run that resumes it starts from. */
  sessionCost(sessionId: string | null | undefined): number {
    if (!sessionId) return 0;
    return (
      this.get<{ usd: number }>(
        "SELECT session_cost_usd AS usd FROM runs WHERE session_id = ? AND session_cost_usd IS NOT NULL ORDER BY id DESC LIMIT 1",
        sessionId,
      )?.usd ?? 0
    );
  }

  /** Count one call of an external MCP tool. */
  countRunTool(id: number, tool: string): void {
    const path = `$."${tool}"`;
    this.run(
      "UPDATE runs SET tools = json_set(COALESCE(tools, '{}'), ?, COALESCE(json_extract(tools, ?), 0) + 1) WHERE id = ?",
      path,
      path,
      id,
    );
    this.runChanged(id);
  }

  /** Record a run's worktree snapshots: at its start, then again with their ends. */
  setRunSnapshots(id: number, snapshots: RepoSnapshot[]): void {
    this.run(
      "UPDATE runs SET snapshots = ? WHERE id = ?",
      snapshots.length ? JSON.stringify(snapshots) : null,
      id,
    );
  }

  queuedRuns(): ScheduledRun[] {
    return this.all<ScheduledRun>(
      `SELECT ${SCHEDULED_RUN} FROM runs WHERE status = 'queued' AND ${ITEM_RUN} ORDER BY id`,
    );
  }

  cancelQueuedRuns(itemId: number): void {
    for (const r of this.runs(itemId))
      if (r.status === "queued") {
        this.runChanged(r.id);
        this.giveBackReview(r, "cancelled");
      }
    this.run(
      "UPDATE runs SET status = 'cancelled', ended_at = ? WHERE item_id = ? AND status = 'queued'",
      now(),
      itemId,
    );
    this.changed();
  }

  finishRun(
    id: number,
    patch: Pick<
      Run,
      | "status"
      | "result"
      | "error"
      | "cost_usd"
      | "num_turns"
      | "duration_ms"
      | "session_id"
      | "log_path"
    > &
      Partial<Pick<Run, "review_verdict">>,
  ): void {
    const before = this.runById(id);
    if (before) this.giveBackReview(before, patch.status);
    this.run(
      `UPDATE runs SET status = ?, result = ?, error = ?, cost_usd = ?, num_turns = ?, duration_ms = ?,
              session_id = COALESCE(?, session_id), log_path = ?, review_verdict = COALESCE(?, review_verdict), ended_at = ? WHERE id = ?`,
      patch.status,
      patch.result,
      patch.error,
      patch.cost_usd,
      patch.num_turns,
      patch.duration_ms,
      patch.session_id,
      patch.log_path,
      patch.review_verdict ?? null,
      now(),
      id,
    );
    this.changed();
    this.runChanged(id);
  }

  /**
   * Only a review that ran counts toward its item's max_reviews: a counted
   * review run that ends stopped, cancelled or failed without a recorded
   * verdict gives its review back. One with a verdict ran, whatever it ends
   * as (finishRun keeps the verdict). An interrupted one does not: the run
   * that resumes it carries the count on. Call before the run's status changes.
   */
  private giveBackReview(run: Run, status: RunStatus): void {
    if (
      !run.counts_review ||
      run.review_verdict !== null ||
      (run.status !== "queued" && run.status !== "running") ||
      (status !== "failed" && status !== "cancelled")
    )
      return;
    this.workItems.giveBackReview(run.item_id);
  }

  runById(id: number): Run | undefined {
    return this.get<Run>(`SELECT * FROM runs WHERE id = ? AND ${ITEM_RUN}`, id);
  }

  /** The run of `harness` that ended last, whatever its status (#88). */
  lastEndedRun(harness: string): Run | undefined {
    return this.get<Run>(
      `SELECT * FROM runs WHERE harness = ? AND ended_at IS NOT NULL AND ${ITEM_RUN} ORDER BY ended_at DESC, id DESC LIMIT 1`,
      harness,
    );
  }

  runsForAgent(name: string, limit = 50): Run[] {
    return this.all<Run>(
      `SELECT * FROM runs WHERE agent = ? AND ${ITEM_RUN} ORDER BY id DESC LIMIT ?`,
      name,
      limit,
    );
  }

  runs(itemId: number): Run[] {
    return this.all<Run>(
      "SELECT * FROM runs WHERE item_id = ? ORDER BY id",
      itemId,
    );
  }

  /** Runs of every kind, newest first, with their Work Item's or Conversation's title. */
  recentRuns(
    filter: {
      status?: RunStatus;
      agent?: string;
      factoryId?: number;
      limit?: number;
    } = {},
  ): (
    | (Run & { item_title: string; conversation_title: null })
    | (ConversationTurn & { item_title: null; conversation_title: string })
  )[] {
    return this.all(
      `SELECT r.*, w.title AS item_title, c.title AS conversation_title FROM runs r
       LEFT JOIN work_items w ON w.id = r.item_id
       LEFT JOIN conversations c ON c.id = r.conversation_id
       WHERE (? IS NULL OR r.status = ?) AND (? IS NULL OR r.agent = ?) AND (? IS NULL OR r.factory_id = ?)
       ORDER BY r.id DESC LIMIT ?`,
      filter.status ?? null,
      filter.status ?? null,
      filter.agent ?? null,
      filter.agent ?? null,
      filter.factoryId ?? null,
      filter.factoryId ?? null,
      filter.limit ?? 200,
    );
  }

  /** Distinct agent names that have runs, for filtering. */
  runAgents(): string[] {
    return this.all<{ agent: string }>(
      `SELECT DISTINCT agent FROM runs WHERE ${ITEM_RUN} ORDER BY agent`,
    ).map((r) => r.agent);
  }

  /** Runs running now, Conversation Turns included, of one factory or all. */
  liveCount(factoryId?: number): number {
    return (
      this.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM runs WHERE status = 'running' AND (? IS NULL OR factory_id = ?)",
        factoryId ?? null,
        factoryId ?? null,
      )?.n ?? 0
    );
  }

  runningRuns(): ScheduledRun[] {
    return this.all<ScheduledRun>(
      `SELECT ${SCHEDULED_RUN} FROM runs WHERE status = 'running' AND ${ITEM_RUN} ORDER BY id`,
    );
  }

  /** The latest session of an agent within a work item (before a run, when given), for follow-ups. */
  latestAgentSession(
    itemId: number,
    agent: string,
    beforeRunId = Number.MAX_SAFE_INTEGER,
  ): string | undefined {
    return this.get<{ session_id: string }>(
      // A Best-of-N attempt's session counts only once it is picked (#23).
      `SELECT session_id FROM runs WHERE item_id = ? AND agent = ? AND role = 'agent' AND session_id IS NOT NULL AND id < ?
         AND (attempt IS NULL OR attempt IN (SELECT attempt FROM item_attempts WHERE item_id = runs.item_id AND status = 'picked'))
       ORDER BY id DESC LIMIT 1`,
      itemId,
      agent,
      beforeRunId,
    )?.session_id;
  }

  /**
   * End a running run that Nakara cut short: a restart, or a drain that ran
   * out of time. Adds the run's cost to its work item first. What can continue
   * is `interrupted`, not failed: a foreman turn's events are still pending, so
   * the next turn handles them, and an agent run with a session gets a queued
   * follow-up that resumes it. An agent run fails when it has no session to
   * continue, or when its item's budget is spent (its own cost included) or
   * its runs are used up: the failure report lets the foreman ask for a raise. A run of a closed work
   * item is cancelled. `error` is the reason recorded on the run. Call inside a
   * transaction.
   */
  interruptRun(
    id: number,
    ended: Pick<
      Run,
      "result" | "cost_usd" | "num_turns" | "duration_ms" | "session_id"
    >,
    reason: string,
  ): {
    status: "interrupted" | "failed" | "cancelled";
    error: string;
    resume?: Run;
  } {
    // biome-ignore lint/style/noNonNullAssertion: Runs are never deleted.
    const run = this.runById(id)!;
    this.workItems.addCost(run.item_id, ended.cost_usd);
    // biome-ignore lint/style/noNonNullAssertion: A run always belongs to an existing work item.
    const item = this.workItems.item(run.item_id)!;
    const session = ended.session_id ?? run.session_id;
    let status: "interrupted" | "failed" | "cancelled" = "interrupted";
    let error = reason;
    if (item.stage === "complete" || item.stage === "cancelled")
      status = "cancelled";
    else if (run.role === "agent" && !session) {
      status = "failed";
      error = `${reason} It had not started a session, so there is nothing to continue.`;
    } else if (run.role === "agent" && item.cost_usd >= item.budget_usd) {
      status = "failed";
      error = `${reason} The budget is spent ($${item.cost_usd.toFixed(2)} of $${item.budget_usd.toFixed(2)}), so it was not resumed.`;
    } else if (run.role === "agent" && item.run_count >= item.max_runs) {
      status = "failed";
      error = `${reason} The work item used its ${item.max_runs} runs, so it was not resumed.`;
    }
    const resume =
      status === "interrupted" && run.role === "agent" && session
        ? this.createRun({
            item_id: run.item_id,
            role: "agent",
            agent: run.agent,
            agent_type: run.agent_type,
            harness: run.harness,
            model: run.model,
            session_id: session,
            status: "queued",
            input: RESUME_INPUT,
            counts_review: run.counts_review,
            attempt: run.attempt,
          })
        : undefined;
    // The judgment of an interrupted score run waits on the run that continues it.
    if (resume && run.agent_type === "SCORE")
      this.run(
        "UPDATE scores SET score_run_id = ? WHERE score_run_id = ?",
        resume.id,
        id,
      );
    const recorded = resume
      ? `${error} Run #${resume.id} continues it in the same session.`
      : error;
    this.finishRun(id, {
      status,
      result: ended.result,
      error: recorded,
      cost_usd: ended.cost_usd,
      num_turns: ended.num_turns,
      duration_ms: ended.duration_ms,
      session_id: session,
      log_path: run.log_path,
    });
    return resume
      ? { status, error: recorded, resume }
      : { status, error: recorded };
  }

  /**
   * Startup recovery: interrupt the runs a stopped Nakara left 'running'
   * (see interruptRun). Returns each run with the status and error it ended with.
   * Only runs of other instances are orphans: the Store holds the database's
   * lock, so every other instance is dead. Runs this instance started are live.
   */
  recoverOrphanedRuns(): (ScheduledRun &
    Pick<ReturnType<RunRepository["interruptRun"]>, "status" | "error">)[] {
    return transaction(this.db, () => {
      // A Conversation Turn is not resumed: the Operator asks again, and the
      // next turn resumes the Conversation's session. What it cost so far stays.
      const { changes } = this.db
        .prepare(
          `UPDATE runs SET status = 'interrupted', error = ?, ended_at = ?
           WHERE status = 'running' AND instance_id IS NOT ? AND conversation_id IS NOT NULL`,
        )
        .run(
          "Nakara restarted while this turn was in progress.",
          now(),
          this.instanceId,
        );
      if (changes) this.changed();
      return this.all<ScheduledRun>(
        `SELECT ${SCHEDULED_RUN} FROM runs WHERE status = 'running' AND instance_id IS NOT ? AND ${ITEM_RUN} ORDER BY id`,
        this.instanceId,
      ).map((r) => {
        const { status, error } = this.interruptRun(
          r.id,
          {
            result: null,
            cost_usd: r.cost_usd,
            num_turns: r.num_turns,
            duration_ms: null,
            session_id: r.session_id,
          },
          "Nakara restarted while this run was in progress.",
        );
        return { ...r, status, error };
      });
    });
  }
}
