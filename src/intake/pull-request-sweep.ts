// The PR part of the GitHub poll (#178), made cheap: one `gh pr list` per
// repository answers for every open PR, and keeps the read model that the
// Foreman's list_pull_requests and the UI read. A tracked PR is read further
// only when that list says something changed:
// - its feedback (three REST lists) when its updatedAt moved, and in full
//   every RECONCILE_MS as a safety net;
// - its state when it left the open list (merged or closed);
// - its checks while the gate waits on them, once the list no longer shows
//   them pending.
// A repository whose list fails falls back to reading each of its PRs, as
// before.
import type { Store } from "../db.ts";
import {
  LIST_LIMIT,
  type ListPullRequests,
  type OpenPullRequest,
  summarize,
} from "../orchestrator/open-pull-requests.ts";

/** `<prefix><item id>`: the PR url and updatedAt whose feedback was read. */
export const PR_SEEN = "github:prSeen:";
/** `<prefix><owner/name>`: a repository's open PRs, the read model. */
export const OPEN_PRS = "github:openPrs:";
const RECONCILED = "github:prsReconciledAt";
/** How often every open PR's feedback is read whatever its updatedAt says. */
export const RECONCILE_MS = 15 * 60_000;

export interface OpenPrsModel {
  /** When the list was last read. */
  at: string | null;
  pullRequests: OpenPullRequest[];
  /** Why the last read failed; the PRs are then those of the read before. */
  error: string | null;
  /** The list reached gh's limit: there may be more open PRs. */
  truncated?: boolean;
}

export const openPrsModel = (store: Store, repo: string): OpenPrsModel => {
  const saved = store.getKv(OPEN_PRS + repo);
  return saved
    ? (JSON.parse(saved) as OpenPrsModel)
    : { at: null, pullRequests: [], error: null };
};

const PR = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/;
export const repoOfPr = (url: string): string | undefined => PR.exec(url)?.[1];

/** What the sweep needs of the PR gate and the feedback poller. */
export interface SweepPorts {
  list: ListPullRequests;
  /** The gate's poll; `known` skips what the list already said. */
  gate(
    itemId: number,
    known?: { url: string; state: string; checks: string },
  ): Promise<string | undefined>;
  feedback(itemId: number, factoryId: number): Promise<void>;
  now(): number;
}

/** What failed, in GitHub's words: gh's stderr when it gave one, not the command line. */
const message = (error: unknown) => {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  const text =
    typeof stderr === "string" && stderr.trim()
      ? stderr
      : error instanceof Error
        ? error.message
        : String(error);
  return text.trim().slice(0, 500);
};

/**
 * Sweep the open PRs of `repos` and of every tracked item. Resolves to the
 * failures, one line each; one failure never stops the rest.
 */
export async function sweepPullRequests(
  store: Store,
  repos: Iterable<string>,
  ports: SweepPorts,
): Promise<string[]> {
  const failed: string[] = [];
  const items = store.itemsWithOpenPr();
  const all = new Set(repos);
  for (const item of items) {
    const repo = item.pr_url && repoOfPr(item.pr_url);
    if (repo) all.add(repo);
  }
  // Serial, as GitHub asks of polling clients (secondary rate limits).
  const open = new Map<string, Map<string, OpenPullRequest>>();
  for (const repo of all) {
    const before = openPrsModel(store, repo);
    try {
      const listed = await ports.list(repo);
      const pullRequests = summarize(repo, listed);
      store.setKv(
        OPEN_PRS + repo,
        JSON.stringify({
          at: new Date(ports.now()).toISOString(),
          pullRequests,
          error: null,
          truncated: listed.length >= LIST_LIMIT,
        } satisfies OpenPrsModel),
      );
      open.set(repo, new Map(pullRequests.map((pr) => [pr.url, pr])));
    } catch (error) {
      failed.push(`${repo}: ${message(error)}`);
      store.setKv(
        OPEN_PRS + repo,
        JSON.stringify({ ...before, error: message(error) }),
      );
    }
  }

  const now = ports.now();
  const full = now - Number(store.getKv(RECONCILED) ?? 0) >= RECONCILE_MS;
  for (const item of items) {
    const url = item.pr_url as string;
    const repo = repoOfPr(url);
    const listing = repo ? open.get(repo) : undefined;
    const pr = listing?.get(url);
    try {
      if (!pr) {
        // Not listed: merged, closed, or its repository did not list.
        const state = await ports.gate(item.id);
        if (state === "OPEN") await ports.feedback(item.id, item.factory_id);
        continue;
      }
      await ports.gate(item.id, { url, state: "OPEN", checks: pr.checks });
      const seen = `${url}@${pr.updatedAt}`;
      if (full || store.getKv(PR_SEEN + item.id) !== seen) {
        await ports.feedback(item.id, item.factory_id);
        store.setKv(PR_SEEN + item.id, seen);
      }
    } catch (error) {
      failed.push(`item ${item.id}: ${message(error)}`);
    }
  }
  if (full) store.setKv(RECONCILED, String(now));
  return failed;
}
