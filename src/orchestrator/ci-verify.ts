// The verify of a repository with `verifyOnCi`: its CI runs the full suite
// once, on the pushed PR head, and Nakara reads that result instead of
// running the same commands again. The implementation agent need not wait for
// CI, since the run's report carries the result. When CI gives no answer, the
// caller runs the repository's `verify` commands.
import { setTimeout as sleep } from "node:timers/promises";
import {
  CHECKS_NOT_REPORTED,
  type PrCheck,
  readFailedLogs,
  readPrChecks,
} from "../domain/checks.ts";
import type { VerifyOutcome } from "../runner/verify.ts";

/** GitHub as this reads it; tests replace it. */
export interface CiReader {
  readPrChecks(prUrl: string): Promise<PrCheck[]>;
  readFailedLogs(checks: PrCheck[]): Promise<string | null>;
  /** Milliseconds between two reads. */
  pollMs: number;
  /** How long the first check may take to appear. */
  graceMs: number;
}

export const GH_CI: CiReader = {
  readPrChecks: (prUrl) => readPrChecks(prUrl),
  readFailedLogs: (checks) => readFailedLogs(checks),
  pollMs: 15_000,
  graceMs: 3 * 60_000,
};

/** Reads in a row that may fail before CI counts as unreadable. */
const MAX_READ_ERRORS = 3;

export type CiVerify =
  | { answered: true; outcome: VerifyOutcome }
  | { answered: false; reason: string };

/**
 * Wait for the checks of the PR's head and read them as a verify. Not
 * answered when the PR has no CI, its checks never appear, cannot be read, or
 * do not finish within `timeoutMs`; and when `signal` stops the wait.
 */
export async function verifyOnCi(
  ci: CiReader,
  prUrl: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CiVerify> {
  const started = Date.now();
  const no = (reason: string): CiVerify => ({ answered: false, reason });
  let errors = 0;
  let finished = false;
  while (!signal.aborted) {
    let checks: PrCheck[] | null = null;
    try {
      checks = await ci.readPrChecks(prUrl);
      errors = 0;
    } catch (error) {
      if (++errors >= MAX_READ_ERRORS)
        return no(`its checks could not be read: ${String(error)}`);
    }
    const waited = Date.now() - started;
    if (checks) {
      if (checks.length === 0) return no("the pull request has no CI");
      const failed = checks.filter(
        (c) => c.bucket === "fail" || c.bucket === "cancel",
      );
      const pending = checks.some((c) => c.bucket === "pending");
      if (failed.length > 0 && !pending)
        return {
          answered: true,
          outcome: {
            status: "failed",
            source: "ci",
            commands: commandsOf(checks),
            failed: failed.map((c) => c.name).join(", "),
            tail: (await ci.readFailedLogs(checks).catch(() => null)) ?? "",
          },
        };
      // Read twice: one app's quick check can pass before the others appear.
      if (!pending && finished)
        return {
          answered: true,
          outcome: {
            status: "passed",
            source: "ci",
            commands: commandsOf(checks),
          },
        };
      finished = !pending;
      if (
        waited >= ci.graceMs &&
        checks.every((c) => c.name === CHECKS_NOT_REPORTED)
      )
        return no("no check appeared on the pull request");
    }
    if (waited >= timeoutMs)
      return no(`CI did not finish in ${Math.round(timeoutMs / 60_000)} min`);
    await sleep(ci.pollMs, undefined, { signal }).catch(() => {});
  }
  return no("the wait was stopped");
}

const commandsOf = (checks: PrCheck[]): VerifyOutcome["commands"] =>
  checks
    .filter((c) => c.bucket !== "skipping")
    .map((c) => ({
      command: c.name,
      ok: c.bucket === "pass",
      durationMs: 0,
    }));
