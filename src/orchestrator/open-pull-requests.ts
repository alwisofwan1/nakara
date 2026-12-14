// The open pull requests of a factory's repositories, read on the host with
// its own `gh` for a Conversation Turn's snapshot (#178), so the Foreman can
// answer "which PRs are open?" from a read tool, without Bash.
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

export interface OpenPullRequestsRead {
  pullRequests: OpenPullRequest[];
  /** Repositories that could not be read, and why. */
  errors: { repo: string; error: string }[];
}

/** Lists a repository's open pull requests as `gh pr list --json` gives them. */
export type ListPullRequests = (repo: string) => Promise<unknown[]>;

const FIELDS =
  "number,title,url,author,isDraft,reviewDecision,reviewRequests,statusCheckRollup,updatedAt";

export const ghListPullRequests: ListPullRequests = async (repo) =>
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
        "50",
        "--json",
        FIELDS,
      ],
      undefined,
      30_000,
    ),
  );

const summary = (repo: string, pr: GhListedPullRequest): OpenPullRequest => ({
  repo,
  number: pr.number,
  title: pr.title,
  url: pr.url,
  author: pr.author?.login ?? null,
  draft: pr.isDraft,
  checks: checksState(pr.statusCheckRollup ?? []),
  reviewDecision: pr.reviewDecision || null,
  reviewRequested: pr.reviewRequests
    .map((r) => r.login ?? r.name ?? r.slug ?? "")
    .filter(Boolean),
  updatedAt: pr.updatedAt,
});

/** How long a repository's read answers the next turns (#168: no fetch per message). */
const FRESH_MS = 60_000;

export class OpenPullRequests {
  private readonly list: ListPullRequests;
  private readonly now: () => number;
  /** Each repository's last good read; a failed read is never kept. */
  private readonly cache = new Map<
    string,
    { at: number; pullRequests: OpenPullRequest[] }
  >();
  constructor(
    list: ListPullRequests = ghListPullRequests,
    now: () => number = Date.now,
  ) {
    this.list = list;
    this.now = now;
  }

  /** Each repository's open pull requests, read in parallel. */
  async read(repos: string[]): Promise<OpenPullRequestsRead> {
    const errors: OpenPullRequestsRead["errors"] = [];
    // One repository that cannot be read must not hide the others.
    const read = await Promise.all(
      repos.map(async (repo) => {
        const cached = this.cache.get(repo);
        if (cached && this.now() - cached.at < FRESH_MS)
          return cached.pullRequests;
        try {
          const listed = (await this.list(repo)) as GhListedPullRequest[];
          const pullRequests = listed.map((pr) => summary(repo, pr));
          this.cache.set(repo, { at: this.now(), pullRequests });
          return pullRequests;
        } catch (error) {
          errors.push({
            repo,
            error: (error instanceof Error ? error.message : String(error))
              .trim()
              .slice(0, 500),
          });
          return [];
        }
      }),
    );
    return { pullRequests: read.flat(), errors };
  }
}

/** What a Conversation Turn reads of GitHub; tests give a fake. */
export type ReadPullRequests = (
  repos: string[],
) => Promise<OpenPullRequestsRead>;

/** One reader for every factory, so its short cache serves them all. */
const shared = new OpenPullRequests();
export const readOpenPullRequests: ReadPullRequests = (repos) =>
  shared.read(repos);
