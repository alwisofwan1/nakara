// Best-of-N implement (#23): a Work Item's first implement dispatch runs as
// N attempts of the same agent and brief, each in its own clone on its own
// branch, none opening a PR. Each attempt's run records how it ended here
// instead of waking the Foreman; once the last one ends, the Foreman hears
// of them all at once.
import type { Run, Store, WorkItem } from "../db.ts";
import type { Attempt } from "../db/attempts.ts";
import type { VerifyOutcome } from "../runner/verify.ts";

/** The verify Nakara ran on an attempt's branch head. */
export interface AttemptVerify extends VerifyOutcome {
  /** owner/name */
  repo: string;
  head: string;
  runId: number;
}

/** How an attempt's run ended, as Nakara checked it. */
export type AttemptEnd =
  | {
      status: "reported";
      repo: string;
      head: string;
      verify: AttemptVerify | null;
    }
  | { status: "out"; reason: string };

/**
 * Record how an attempt's run ended. When it was the last attempt still
 * running, the Foreman hears of them all in one `attempts_done` event.
 */
export function endAttempt(
  store: Store,
  run: Pick<Run, "item_id" | "attempt">,
  end: AttemptEnd,
): void {
  if (!run.attempt) return;
  const attempts = store.repos.attempts;
  if (attempts.one(run.item_id, run.attempt)?.status !== "running") return;
  attempts.update(
    run.item_id,
    run.attempt,
    end.status === "reported"
      ? {
          status: "reported",
          repo: end.repo,
          head: end.head,
          verify: end.verify ? JSON.stringify(end.verify) : null,
          reason: null,
        }
      : { status: "out", reason: end.reason },
  );
  const all = attempts.of(run.item_id);
  if (all.some((a) => a.status === "running")) return;
  store.addEvent(run.item_id, "attempts_done", {
    summary: attemptsSummary(all, store.runs(run.item_id)),
  });
}

/**
 * Report an agent run's end: to the Foreman as an event, or for an attempt
 * by ending it as out, since it brought no work back.
 */
export function reportRun(
  store: Store,
  run: Pick<Run, "id" | "item_id" | "agent" | "role" | "attempt">,
  kind: "agent_report" | "run_stopped",
  payload: Record<string, unknown>,
): void {
  if (run.attempt) {
    const why =
      kind === "run_stopped"
        ? "the Operator stopped its run"
        : typeof payload.error === "string" && payload.error
          ? `its run failed: ${payload.error.slice(0, 500)}`
          : "its run failed";
    endAttempt(store, run, { status: "out", reason: why });
    return;
  }
  store.addEvent(run.item_id, kind, payload);
}

/** What an attempt's verify says, in a few words. */
export function verifyWords(raw: string | null): string {
  if (!raw) return "no verify";
  try {
    const v = JSON.parse(raw) as AttemptVerify;
    if (v.status === "passed") return "verify passed";
    if (v.status === "failed") return `verify failed (\`${v.failed}\`)`;
    return `verify could not run (${v.reason ?? "unknown"})`;
  } catch {
    return "no verify";
  }
}

/** The Foreman's view of an item's ended attempts, one line each. */
export function attemptsSummary(
  attempts: readonly Attempt[],
  runs: readonly Run[],
): string {
  const lines = attempts.map((a) => {
    const own = runs.filter((r) => r.attempt === a.attempt);
    const cost = own.reduce((sum, r) => sum + r.cost_usd, 0);
    const last = own.at(-1);
    const what =
      a.status === "out"
        ? `out: ${a.reason ?? "no work"}`
        : `pushed \`${a.branch}\` on ${a.repo} at ${a.head?.slice(0, 7)}, ${verifyWords(a.verify)}`;
    return `- Attempt ${a.attempt}${last ? ` (run #${last.id})` : ""}: ${what}; $${cost.toFixed(2)}`;
  });
  return `The ${attempts.length} attempts of the implement ended:\n${lines.join("\n")}`;
}

/**
 * A run's claude budget cap: what is left of its item's budget, shared by
 * the attempts still running (#23, Q4), so N attempts cannot spend it all
 * before the pick.
 */
export function budgetCap(
  store: Store,
  item: Pick<WorkItem, "id" | "budget_usd" | "cost_usd">,
  run: Pick<Run, "attempt">,
): number {
  const left = item.budget_usd - item.cost_usd;
  if (!run.attempt) return left;
  const running = store.repos.attempts
    .of(item.id)
    .filter((a) => a.status === "running").length;
  return left / Math.max(1, running);
}
