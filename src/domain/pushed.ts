// Whether an implement run's work reached the PR is Nakara's call, not the
// agent's: the worktree's HEAD must be the PR's head on GitHub, or an
// ancestor of it. A commit that was never pushed is not on GitHub at all.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type { Definition } from "../definition/load.ts";
import { worktreeHead } from "../runner/head.ts";
import { assertPlainDir } from "../runner/plain-dir.ts";
import { parsePrUrl as parsePr } from "./pr-url.ts";
import {
  findRepository,
  placeOf,
  type RepositoryRules,
} from "./repository-plan.ts";

const exec = promisify(execFile);

/** The commit a pull request's branch is at on GitHub. */
export interface PrHead {
  sha: string;
  branch: string;
  /** The branch the pull request targets. */
  base?: string;
}

/** GitHub, through gh; tests replace it. */
export interface PrIO {
  readPrHead(prUrl: string): Promise<PrHead>;
  /** Whether `sha` is the PR head or one of its ancestors. */
  onPr(prUrl: string, sha: string, head: PrHead): Promise<boolean>;
  /**
   * The commit a branch of `repo` (owner/name) is at on GitHub; null when it
   * does not exist there. For Best-of-N attempts (#23), which push a branch
   * and open no PR.
   */
  readBranchHead?(repo: string, branch: string): Promise<string | null>;
  /** Delete a branch of `repo` on GitHub; one that is gone already is no error (#23). */
  deleteBranch?(repo: string, branch: string): Promise<void>;
}

function parsePrUrl(prUrl: string) {
  const pr = parsePr(prUrl);
  if (!pr) throw new Error("Invalid GitHub pull request URL");
  return pr;
}

export const GH_PR: PrIO = {
  async readPrHead(prUrl) {
    const { owner, name, number } = parsePrUrl(prUrl);
    const { stdout } = await exec(
      "gh",
      ["api", `repos/${owner}/${name}/pulls/${number}`],
      { timeout: 60_000 },
    );
    const pr = JSON.parse(stdout) as {
      head?: { sha?: string; ref?: string };
      base?: { ref?: string };
    };
    if (typeof pr.head?.sha !== "string" || typeof pr.head.ref !== "string")
      throw new Error("Invalid response from GitHub for the pull request");
    return {
      sha: pr.head.sha,
      branch: pr.head.ref,
      ...(typeof pr.base?.ref === "string" && { base: pr.base.ref }),
    };
  },
  async onPr(prUrl, sha, head) {
    if (sha === head.sha) return true;
    const { owner, name } = parsePrUrl(prUrl);
    try {
      const { stdout } = await exec(
        "gh",
        ["api", `repos/${owner}/${name}/compare/${sha}...${head.sha}`],
        { timeout: 60_000 },
      );
      const { status } = JSON.parse(stdout) as { status?: string };
      // The PR head is `sha` or ahead of it.
      return status === "identical" || status === "ahead";
    } catch (error) {
      // GitHub does not know a commit that was never pushed.
      if (/HTTP (404|422)\b/.test(String((error as Error).message)))
        return false;
      throw error;
    }
  },
  async readBranchHead(repo, branch) {
    try {
      const { stdout } = await exec(
        "gh",
        [
          "api",
          `repos/${repo}/branches/${branch.split("/").map(encodeURIComponent).join("/")}`,
        ],
        { timeout: 60_000 },
      );
      const sha = (JSON.parse(stdout) as { commit?: { sha?: string } }).commit
        ?.sha;
      return typeof sha === "string" ? sha : null;
    } catch (error) {
      if (/HTTP 404\b/.test(String((error as Error).message))) return null;
      throw error;
    }
  },
  async deleteBranch(repo, branch) {
    try {
      await exec(
        "gh",
        [
          "api",
          "-X",
          "DELETE",
          `repos/${repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
        ],
        { timeout: 60_000 },
      );
    } catch (error) {
      if (/HTTP (404|422)\b/.test(String((error as Error).message))) return;
      throw error;
    }
  },
};

/** A worktree whose HEAD is not on the PR. */
export interface Unpushed {
  /** owner/name */
  slug: string;
  /** The worktree's HEAD, or null when it cannot be read. */
  local: string | null;
  head: PrHead;
}

/**
 * The PR repository's worktree in the item's workspace, when its HEAD is not
 * on the PR. Without that worktree (a PR in another repository, a removed
 * workspace) there is nothing to compare.
 */
export async function findUnpushed(
  io: PrIO,
  def: Definition,
  workDir: string,
  itemId: number,
  prUrl: string,
  head: PrHead,
  /** The picked Best-of-N attempt (#23), whose clone the implement works in. */
  attempt: number | null = null,
  /** The rules the item works by (itemRules), which say where the clone is. */
  rules: RepositoryRules[] = [],
): Promise<Unpushed | null> {
  const { owner, name } = parsePrUrl(prUrl);
  const repo = findRepository(def, { owner, name });
  if (!repo) return null;
  const slug = `${repo.owner}/${repo.name}`;
  const root = join(
    workDir,
    attempt ? `item-${itemId}.a${attempt}` : `item-${itemId}`,
  );
  const worktree = join(root, placeOf(rules, slug).folder);
  const local = await assertPlainDir(root, worktree).then(
    () => worktreeHead(worktree),
    () => null,
  );
  if (local === null)
    return (await exists(worktree)) ? { slug, local, head } : null;
  return (await io.onPr(prUrl, local, head)) ? null : { slug, local, head };
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

export const prHeadReadError = (prUrl: string, error: unknown): string =>
  `Could not look up ${prUrl} on GitHub to check that the work is on it: ${String(error)}\nNakara's gh needs read access to the repository's pull requests and commits. Resolve access or connectivity, then send a message to retry.`;

/** Why the work is not on the PR, phrased as an instruction for the foreman. */
export function unpushedRefusal(u: Unpushed, prUrl: string): string {
  const where =
    u.local === null
      ? `Nakara could not read the HEAD of the ${u.slug} worktree`
      : `The ${u.slug} worktree is at ${u.local}`;
  return `The work is not on the PR: ${where}, but ${prUrl} is at ${u.head.sha} (branch ${u.head.branch}), and its checks ran there. Send the implementation agent a follow_up to push its commits, e.g. \`git push origin HEAD:${u.head.branch}\`, before you hand off.`;
}

/** Why a pull request to the wrong branch is not handed off, as an instruction for the foreman. */
export const wrongBaseRefusal = (
  prUrl: string,
  base: string | undefined,
  required: string,
): string =>
  `The pull request targets the wrong branch: ${prUrl} targets \`${base ?? "an unknown branch"}\`, but this repository's rules require \`${required}\`. Send the implementation agent a follow_up to change it with \`gh pr edit ${prUrl} --base ${required}\` and to check that the diff has only this work: a branch started elsewhere needs a rebase onto \`origin/${required}\`, pushed to a new branch and pull request, because force pushes are not allowed.`;

/** The operator's view of the same. */
export const wrongBaseStatus = (
  prUrl: string,
  base: string | undefined,
  required: string,
): string =>
  `Not handed off yet: ${prUrl} targets ${base ?? "an unknown branch"}, and this repository's pull requests must target ${required}. Waiting for it to be changed.`;

/** What a refused handoff adds to the refusal while the push-only follow_up is unused. */
export const PUSH_ONLY_OFFER =
  "Use follow_up with push_only: true: Nakara sends the implementation agent a push-only prompt, and it does not count toward the revision cap. It is offered once; if the work is still not on the PR after it, the item waits for a human.";

/** The push-only follow_up's prompt, written by Nakara rather than the foreman. */
export const pushOnlyPrompt = (branch: string) =>
  `Push only. Nakara checked the PR and your committed work is not on it: the PR branch \`${branch}\` on GitHub does not contain your worktree's HEAD. Push the commits you already made, e.g. \`git push origin HEAD:${branch}\`, then confirm that \`gh pr view --json headRefOid\` shows your HEAD. Make no code changes: do not edit files, commit, amend, rebase or force-push, and do not address anything else. If the push is rejected, report why instead. Report the pushed SHA.`;

/** The operator's view once the push-only follow_up did not get the work onto the PR. */
export function unpushedPaused(u: Unpushed, prUrl: string): string {
  return `The work is still not on ${prUrl} after a push-only follow-up: the ${u.slug} worktree is at ${u.local ? short(u.local) : "an unreadable HEAD"}, the PR at ${short(u.head.sha)}. Push the commits by hand (\`git push origin HEAD:${u.head.branch}\` in the worktree), or tell the factory how to proceed.`;
}

/** The operator's view of the same: no foreman instructions. */
export function unpushedStatus(u: Unpushed, prUrl: string): string {
  return `The work is not on ${prUrl} yet: the ${u.slug} worktree is at ${u.local ? short(u.local) : "an unreadable HEAD"}, the PR at ${short(u.head.sha)}. Waiting for it to be pushed.`;
}

export const short = (sha: string) => sha.slice(0, 7);
