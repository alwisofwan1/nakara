// The open pull requests of a repository, as one `gh pr list` gives them
// (#178). The GitHub poll reads each repository once per poll and keeps the
// result as a read model; the Foreman's list_pull_requests reads that.
import { run } from "../runner/workspace.ts";

/** Check runs carry status and conclusion; commit statuses carry state. */
export interface GhCheck {
  status?: string;
  conclusion?: string;
  state?: string;
}

export type ChecksState = "passing" | "failing" | "pending" | "none";

const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

/** One word for a pull request's checks: any failure fails it, any unfinished one holds it. */
export function checksState(checks: GhCheck[]): ChecksState {
  const outcome = checks.map((c) => c.conclusion || c.state || "");
  if (checks.length === 0) return "none";
  if (outcome.some((o) => FAILED.has(o))) return "failing";
  return checks.some(
    (c, i) =>
      (c.status && c.status !== "COMPLETED") ||
      outcome[i] === "PENDING" ||
      outcome[i] === "EXPECTED" ||
      outcome[i] === "",
  )
    ? "pending"
    : "passing";
}

/** The subset of `gh pr list --json` read here. */
interface GhListedPullRequest {
  number: number;
  title: string;
  url: string;
  author: { login: string } | null;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequests: { login?: string; name?: string; slug?: string }[];
  statusCheckRollup: GhCheck[] | null;
  updatedAt: string;
}

export interface OpenPullRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string | null;
  draft: boolean;
  checks: ChecksState;
  /** APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED; null when GitHub names none. */
  reviewDecision: string | null;
  /** The people and teams asked to review it. */
  reviewRequested: string[];
  updatedAt: string;
}

/** Lists a repository's open pull requests as `gh pr list --json` gives them. */
export type ListPullRequests = (
  repo: string,
  /** GH_TOKEN for the read, such as the GitHub App's (#187); gh's own login without. */
  env?: Record<string, string>,
) => Promise<unknown[]>;

/** The most open PRs one list reads; more are swept one by one (#178). */
export const LIST_LIMIT = 100;

const FIELDS =
  "number,title,url,author,isDraft,reviewDecision,reviewRequests,statusCheckRollup,updatedAt";

export const ghListPullRequests: ListPullRequests = async (repo, env) =>
  JSON.parse(
    await run(
      "gh",
      [
        "pr",
        "list",
        "-R",
        repo,
        "--state",
        "open",
        "--limit",
        String(LIST_LIMIT),
        "--json",
        FIELDS,
      ],
      undefined,
      30_000,
      env,
    ),
  );

/** The open pull requests of one repository from its `gh pr list --json` answer. */
export const summarize = (repo: string, listed: unknown[]): OpenPullRequest[] =>
  (listed as GhListedPullRequest[]).map((pr) => ({
    repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.author?.login ?? null,
    draft: pr.isDraft,
    checks: checksState(pr.statusCheckRollup ?? []),
    reviewDecision: pr.reviewDecision || null,
    reviewRequested: (pr.reviewRequests ?? [])
      .map((r) => r.login ?? r.name ?? r.slug ?? "")
      .filter(Boolean),
    updatedAt: pr.updatedAt,
  }));
