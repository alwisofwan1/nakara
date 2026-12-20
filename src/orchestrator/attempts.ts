// Best-of-N implement (#23): a Work Item's first implement dispatch runs as
// N attempts of the same agent and brief, each in its own clone on its own
// branch, none opening a PR. Each attempt's run records how it ended here
// instead of waking the Foreman. Once the last one ends, a read-only PICK run
// compares them (or Nakara takes the only one with work, or the Operator
// picks); the picked attempt's agent opens the PR in its own session and
// carries on as a single implement would, and the others are deleted when it
// starts.
import type { Run, Store, WorkItem } from "../db.ts";
import type { Attempt } from "../db/attempts.ts";
import type { VerifyOutcome } from "../runner/verify.ts";
import { clip } from "./prompts.ts";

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
      /** `git diff --shortstat` against the default branch, when Nakara could read it. */
      diffStat?: string | null;
    }
  | { status: "out"; reason: string };

/**
 * Record how an attempt's run ended. When it was the last attempt still
 * running: none with work tells the Foreman and pauses the item; one with
 * work is picked; several are compared by a PICK run.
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
          diff_stat: end.diffStat ?? null,
        }
      : { status: "out", reason: end.reason },
  );
  const all = attempts.of(run.item_id);
  if (all.some((a) => a.status === "running")) return;
  const reported = all.filter((a) => a.status === "reported");
  if (!reported.length) {
    store.addEvent(run.item_id, "attempts_done", {
      summary: attemptsSummary(all, store.runs(run.item_id)),
    });
    store.updateItem(run.item_id, { status: "paused" });
    store.addMessage(
      run.item_id,
      "factory",
      `No attempt produced a change: none of the ${all.length} attempts pushed its branch. Resume the work item to let the foreman dispatch the implement again (as one run), or cancel it.`,
    );
    return;
  }
  if (reported.length === 1) {
    // biome-ignore lint/style/noNonNullAssertion: Checked above.
    const only = reported[0]!;
    pickAttempt(
      store,
      run.item_id,
      only.attempt,
      "nakara",
      "the only attempt that pushed work",
    );
    return;
  }
  store.createRun({
    item_id: run.item_id,
    role: "agent",
    agent: PICK_AGENT,
    agent_type: "PICK",
    harness: "claude",
    model: null,
    session_id: null,
    status: "queued",
    input: `Compare the ${reported.length} attempts and pick one.`,
  });
}

/** The name a PICK run is recorded under; it runs as the factory's REVIEW agent. */
export const PICK_AGENT = "pick";

/** Who picked an attempt. */
export type Picker = "pick" | "nakara" | "operator";

const PICKED_BY: Record<Picker, string> = {
  pick: "The pick run",
  nakara: "Nakara",
  operator: "The Operator",
};

/** The picked attempt's follow-up that has not started yet, if any. */
function waitingFollowUp(store: Store, itemId: number, attempt: number) {
  return store
    .runs(itemId)
    .find((r) => r.attempt === attempt && r.status === "queued");
}

/**
 * Whether a pick can still be made or changed: every attempt ended, and none
 * is picked, or the picked one's follow-up has not started (Q3).
 */
export function pickOpen(store: Store, itemId: number): boolean {
  const all = store.repos.attempts.of(itemId);
  if (!all.length || all.some((a) => a.status === "running")) return false;
  if (!all.some((a) => a.status === "reported")) return false;
  const current = store.repos.attempts.picked(itemId);
  return !current || Boolean(waitingFollowUp(store, itemId, current.attempt));
}

/**
 * Pick attempt `k`: its agent is asked, in its own session, to open the
 * draft PR from its branch. Another pick replaces this one until that
 * follow-up starts (Q3); the others are deleted once it does. Returns why
 * it cannot pick, or null.
 */
export function pickAttempt(
  store: Store,
  itemId: number,
  k: number,
  by: Picker,
  reason: string,
): string | null {
  const attempts = store.repos.attempts;
  const chosen = attempts.one(itemId, k);
  if (!chosen) return `Attempt ${k} does not exist.`;
  if (chosen.status === "picked") return null;
  if (chosen.status !== "reported")
    return `Attempt ${k} has no work to pick (${chosen.status}).`;
  const all = attempts.of(itemId);
  if (all.some((a) => a.status === "running"))
    return "Attempts are still running.";
  const current = attempts.picked(itemId);
  if (current) {
    const queued = waitingFollowUp(store, itemId, current.attempt);
    if (!queued)
      return `Attempt ${current.attempt} was picked and its agent already continues; the pick is final.`;
    store.finishRun(queued.id, {
      status: "cancelled",
      result: null,
      error: `${PICKED_BY[by]} picked attempt ${k} instead.`,
      cost_usd: 0,
      num_turns: null,
      duration_ms: 0,
      session_id: queued.session_id,
      log_path: queued.log_path,
    });
    attempts.update(itemId, current.attempt, {
      status: "reported",
      reason: null,
    });
  }
  const last = store
    .runs(itemId)
    .filter((r) => r.attempt === k)
    .at(-1);
  if (!last) return `Attempt ${k} has no run.`;
  attempts.update(itemId, k, {
    status: "picked",
    reason: `${PICKED_BY[by]}: ${clip(reason, 2000)}`,
  });
  store.createRun({
    item_id: itemId,
    role: "agent",
    agent: last.agent,
    agent_type: last.agent_type,
    harness: last.harness,
    model: last.model,
    session_id: last.session_id,
    status: "queued",
    input: pickedPrompt(
      chosen,
      all.length,
      last.session_id ? null : last.input,
    ),
    attempt: k,
  });
  store.addMessage(
    itemId,
    "factory",
    `${PICKED_BY[by]} picked attempt ${k} of ${all.length} (\`${chosen.branch}\`): ${clip(reason, 1000)}`,
  );
  return null;
}

/** What the picked attempt's agent is told; the brief again when it has no session to resume. */
function pickedPrompt(a: Attempt, of: number, brief: string | null): string {
  return `Your attempt was picked out of ${of}. Open a **draft** PR from your branch \`${a.branch}\` with \`gh pr create --draft\`, following the agent instructions (title, body, label), and report its URL. Push any work that is not on the branch yet. Do not start the work over.${brief ? `\n\nThe task was:\n\n${brief}` : ""}`;
}

/** The attempts a pick may choose: those with work whose verify did not fail, or all with work when every verify failed. */
export function eligible(attempts: readonly Attempt[]): Attempt[] {
  const withWork = attempts.filter((a) => a.status === "reported");
  const green = withWork.filter((a) => {
    if (!a.verify) return true;
    try {
      return (JSON.parse(a.verify) as AttemptVerify).status === "passed";
    } catch {
      return false;
    }
  });
  return green.length ? green : withWork;
}

/** The attempt a PICK run's report names (`Pick: a2`), and why. */
export function parsePick(
  report: string | null,
): { attempt: number; reason: string } | null {
  if (!report) return null;
  const m = /^\s*\**pick\**\s*:\s*\**\s*(?:a|attempt\s*)?(\d+)/im.exec(report);
  if (!m) return null;
  const reason = report
    .slice((m.index ?? 0) + m[0].length)
    .replace(/^\**\s*/, "")
    .trim();
  return { attempt: Number(m[1]), reason: reason || "no reason given" };
}

/**
 * Apply a PICK run's outcome. A pick of an attempt that is not eligible, or
 * a pick run that failed, falls back to the first eligible attempt, so the
 * item never waits on a broken pick. Nothing happens once one is picked.
 */
export function applyPick(
  store: Store,
  itemId: number,
  outcome: { ok: boolean; report: string | null; error?: string | null },
): void {
  const attempts = store.repos.attempts.of(itemId);
  if (attempts.some((a) => a.status === "picked")) return;
  const choices = eligible(attempts);
  if (!choices.length) return;
  const named = outcome.ok ? parsePick(outcome.report) : null;
  const valid = named && choices.find((a) => a.attempt === named.attempt);
  if (valid && named) {
    pickAttempt(store, itemId, valid.attempt, "pick", named.reason);
    return;
  }
  // biome-ignore lint/style/noNonNullAssertion: choices is not empty.
  const first = choices[0]!;
  const why = !outcome.ok
    ? `the pick run failed (${clip(outcome.error ?? "no report", 300)}), so Nakara took the first attempt whose verify passed`
    : named
      ? `the pick run named attempt ${named.attempt}, which cannot be picked (no work, or its verify failed while another passed), so Nakara took the first eligible attempt`
      : "the pick run named no attempt, so Nakara took the first attempt whose verify passed";
  pickAttempt(store, itemId, first.attempt, "nakara", why);
}

/**
 * Report an agent run's end: to the Foreman as an event, or for an attempt
 * by ending it as out, since it brought no work back.
 */
export function reportRun(
  store: Store,
  run: Pick<
    Run,
    "id" | "item_id" | "agent" | "role" | "attempt" | "agent_type"
  >,
  kind: "agent_report" | "run_stopped",
  payload: Record<string, unknown>,
): void {
  // A pick that did not finish falls back to Nakara's own choice.
  if (run.agent_type === "PICK") {
    applyPick(store, run.item_id, {
      ok: false,
      report: null,
      error:
        kind === "run_stopped"
          ? "the Operator stopped it"
          : typeof payload.error === "string"
            ? payload.error
            : "it failed",
    });
    return;
  }
  if (racing(store, run)) {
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

/** Whether the run is one of its item's attempts still racing: not yet picked. */
export function racing(
  store: Store,
  run: Pick<Run, "item_id" | "attempt">,
): boolean {
  return Boolean(
    run.attempt &&
      store.repos.attempts.one(run.item_id, run.attempt)?.status === "running",
  );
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
  if (!racing(store, { item_id: item.id, attempt: run.attempt })) return left;
  const running = store.repos.attempts
    .of(item.id)
    .filter((a) => a.status === "running").length;
  return left / Math.max(1, running);
}
