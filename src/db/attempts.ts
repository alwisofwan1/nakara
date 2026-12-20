import { now, Repository } from "./repository.ts";

/** The most attempts a Work Item may run (#23, Q1). */
export const MAX_ATTEMPTS = 4;

/**
 * Where an attempt is: its run works (running), it reported work pushed to
 * its branch (reported), it ended without any (out); the pick (#23 slice 2)
 * keeps one (picked) and deletes the rest (discarded).
 */
export type AttemptStatus =
  | "running"
  | "reported"
  | "out"
  | "picked"
  | "discarded";

/** One of a Work Item's Best-of-N attempts (#23). */
export interface Attempt {
  item_id: number;
  attempt: number;
  branch: string;
  status: AttemptStatus;
  /** owner/name of the repository its branch is on, once it reported. */
  repo: string | null;
  /** The branch head Nakara verified. */
  head: string | null;
  /** The verify of that head as JSON (VerifyOutcome), when the repository has one. */
  verify: string | null;
  /** Why it is out, or why the pick chose it. */
  reason: string | null;
  /** Its change as `git diff --shortstat` put it when it reported. */
  diff_stat: string | null;
  created_at: string;
  updated_at: string;
}

/** Where a Work Item's attempts are, as Policy reads them. */
export function attemptsState(
  attempts: readonly Attempt[],
): "none" | "open" | "done" {
  if (!attempts.length) return "none";
  if (attempts.some((a) => a.status === "picked")) return "done";
  // Running, or reported and waiting for the pick; when every one is out, none is left to pick.
  return attempts.some((a) => a.status === "running" || a.status === "reported")
    ? "open"
    : "done";
}

/** Reads and writes item_attempts. */
export class AttemptRepository extends Repository {
  private changed(itemId: number): void {
    this.notifier.notify({ type: "item", id: String(itemId) });
  }

  /** Record a Work Item's attempts, one per branch, all running. */
  open(itemId: number, branches: readonly string[]): void {
    const t = now();
    for (const [i, branch] of branches.entries())
      this.run(
        "INSERT INTO item_attempts (item_id, attempt, branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        itemId,
        i + 1,
        branch,
        t,
        t,
      );
    this.changed(itemId);
  }

  of(itemId: number): Attempt[] {
    return this.all<Attempt>(
      "SELECT * FROM item_attempts WHERE item_id = ? ORDER BY attempt",
      itemId,
    );
  }

  /** The picked attempt, whose clone and branch the item's implement works in from then on. */
  picked(itemId: number): Attempt | undefined {
    return this.get<Attempt>(
      "SELECT * FROM item_attempts WHERE item_id = ? AND status = 'picked'",
      itemId,
    );
  }

  one(itemId: number, attempt: number): Attempt | undefined {
    return this.get<Attempt>(
      "SELECT * FROM item_attempts WHERE item_id = ? AND attempt = ?",
      itemId,
      attempt,
    );
  }

  /** Record how an attempt ended, or what the pick made of it. */
  update(
    itemId: number,
    attempt: number,
    fields: Partial<
      Pick<
        Attempt,
        "status" | "repo" | "head" | "verify" | "reason" | "diff_stat"
      >
    >,
  ): void {
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    if (!keys.length) return;
    this.run(
      `UPDATE item_attempts SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE item_id = ? AND attempt = ?`,
      ...keys.map((k) => fields[k] ?? null),
      now(),
      itemId,
      attempt,
    );
    this.changed(itemId);
  }
}
