import { now, Repository } from "./repository.ts";

/** A scorer's judgment of one sampled agent run (#75). */
export interface Score {
  id: number;
  item_id: number;
  /** The judged agent run. */
  run_id: number;
  /** The SCORE run that judges it. */
  score_run_id: number;
  scorer: string;
  /** The judged run's agent. */
  agent: string;
  /** pending until the SCORE run ends with a judgment; failed when its report held no valid one (see totals for runs that ended otherwise). */
  status: "pending" | "scored" | "failed";
  label: string | null;
  score: number | null;
  /** 1 when the score reached the scorer's passingScore. */
  passed: number | null;
  /** The judge's reason, or why the judgment failed. */
  reason: string | null;
  created_at: string;
  scored_at: string | null;
}

/** One scorer's judgments in a factory. */
export interface ScorerTotals {
  scorer: string;
  /** Sampled runs, judged or not. */
  sampled: number;
  scored: number;
  failed: number;
  passed: number;
  /** Mean score of the judged runs; null when none was judged. */
  meanScore: number | null;
}

/** Reads and writes the scores table. */
export class ScoreRepository extends Repository {
  private changed(): void {
    this.notifier.notify({ type: "items", id: "global" });
  }

  /** Record a sampled run; false when the scorer already sampled it. */
  addPending(input: {
    itemId: number;
    runId: number;
    scoreRunId: number;
    scorer: string;
    agent: string;
  }): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO scores (item_id, run_id, score_run_id, scorer, agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(
        input.itemId,
        input.runId,
        input.scoreRunId,
        input.scorer,
        input.agent,
        now(),
      );
    if (result.changes) this.changed();
    return result.changes > 0;
  }

  /** Whether the scorer already sampled the run. */
  sampled(runId: number, scorer: string): boolean {
    return (
      this.get<{ n: number }>(
        "SELECT 1 AS n FROM scores WHERE run_id = ? AND scorer = ?",
        runId,
        scorer,
      ) !== undefined
    );
  }

  byScoreRun(scoreRunId: number): Score | undefined {
    return this.get<Score>(
      "SELECT * FROM scores WHERE score_run_id = ?",
      scoreRunId,
    );
  }

  /** Complete the pending judgment of a SCORE run with a label, or fail it with the reason. */
  finish(
    scoreRunId: number,
    result:
      | { label: string; score: number; passed: boolean; reason: string }
      | { error: string },
  ): void {
    const scored = "label" in result;
    this.db
      .prepare(
        `UPDATE scores SET status = ?, label = ?, score = ?, passed = ?, reason = ?, scored_at = ?
         WHERE score_run_id = ? AND status = 'pending'`,
      )
      .run(
        scored ? "scored" : "failed",
        scored ? result.label : null,
        scored ? result.score : null,
        scored ? (result.passed ? 1 : 0) : null,
        scored ? result.reason : result.error,
        now(),
        scoreRunId,
      );
    this.changed();
  }

  /**
   * Each scorer's totals in the factory, or in every factory; by scorer name.
   * A judgment still pending after its score run ended (failed, cancelled,
   * stopped, interrupted without a session) counts as failed.
   */
  totals(
    factoryId?: number,
    /** Only items that ran Best-of-N attempts (true), or only those that did not (false), #23. */
    bestOfN?: boolean,
  ): ScorerTotals[] {
    const attempts = bestOfN === undefined ? null : bestOfN ? 1 : 0;
    return this.all<ScorerTotals>(
      `SELECT s.scorer AS scorer, COUNT(*) AS sampled,
              SUM(s.status = 'scored') AS scored,
              SUM(s.status = 'failed' OR (s.status = 'pending' AND r.status NOT IN ('queued', 'running'))) AS failed,
              COALESCE(SUM(s.passed), 0) AS passed,
              AVG(s.score) AS meanScore
       FROM scores s JOIN work_items w ON w.id = s.item_id
       JOIN runs r ON r.id = s.score_run_id
       WHERE (? IS NULL OR w.factory_id = ?)
         AND (? IS NULL OR EXISTS (SELECT 1 FROM item_attempts a WHERE a.item_id = w.id) = ?)
       GROUP BY s.scorer ORDER BY s.scorer`,
      factoryId ?? null,
      factoryId ?? null,
      attempts,
      attempts,
    );
  }
}
