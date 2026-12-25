import {
  checksState,
  type GhCheck,
} from "../orchestrator/open-pull-requests.ts";
import { run } from "../runner/workspace.ts";

export interface PullRequestDto {
  title: string;
  repo: string;
  head: string;
  /** The commit the PR's branch is at: the one its checks ran on. */
  headSha: string;
  base: string;
  additions: number;
  deletions: number;
  checks: "passing" | "failing" | "pending" | "none";
  /** What GitHub's review rule still asks for; null when nothing. */
  review: "approval" | "changes" | null;
  /** Whether the factory lets the Operator merge with admin rights. */
  adminMerge: boolean;
}

/** The subset of `gh pr view --json` that the PR handoff card reads. */
export interface GhPullRequest {
  title: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  additions: number;
  deletions: number;
  statusCheckRollup?: GhCheck[];
  /** Empty when the repository asks for no review. */
  reviewDecision?: string | null;
}
export type FetchPullRequest = (url: string) => Promise<GhPullRequest>;

export const fetchGithubPullRequest: FetchPullRequest = async (url) =>
  JSON.parse(
    await run(
      "gh",
      [
        "pr",
        "view",
        url,
        "--json",
        "title,headRefName,headRefOid,baseRefName,additions,deletions,statusCheckRollup,reviewDecision",
      ],
      undefined,
      60_000,
    ),
  );

/** Check runs carry status and conclusion; commit statuses carry state. */
export function pullRequestDto(
  url: string,
  pr: GhPullRequest,
  adminMerge = false,
): PullRequestDto {
  return {
    title: pr.title,
    repo: /github\.com\/([^/]+\/[^/]+)\//.exec(url)?.[1] ?? "",
    head: pr.headRefName,
    headSha: pr.headRefOid,
    base: pr.baseRefName,
    additions: pr.additions,
    deletions: pr.deletions,
    checks: checksState(pr.statusCheckRollup ?? []),
    review:
      pr.reviewDecision === "REVIEW_REQUIRED"
        ? "approval"
        : pr.reviewDecision === "CHANGES_REQUESTED"
          ? "changes"
          : null,
    adminMerge,
  };
}
