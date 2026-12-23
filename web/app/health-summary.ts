import type { LiveState } from "./live-events";

export type Tone = "ok" | "bad" | "idle";

/**
 * What the pill says: the first thing wrong, or that nothing is. Pure, so
 * each case is tested beside it.
 */
export function healthSummary(input: {
  githubError: boolean;
  live: LiveState;
  backup: { at: string | null; stale: boolean } | null;
  failingChecks: number;
}): { tone: Tone; label: string } {
  const { githubError, live, backup, failingChecks } = input;
  if (githubError) return { tone: "bad", label: "GitHub poll failed" };
  if (live === "lost") return { tone: "bad", label: "Reconnecting" };
  if (backup && !backup.at) return { tone: "bad", label: "No backup yet" };
  if (backup?.stale) return { tone: "bad", label: "Backup stale" };
  if (failingChecks > 0)
    return {
      tone: "bad",
      label: `${failingChecks} setup ${failingChecks === 1 ? "check fails" : "checks fail"}`,
    };
  return { tone: "ok", label: "All systems normal" };
}
