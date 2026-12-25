/** A repository as factory.yaml lists it. */
export interface RepoRef {
  owner: string;
  name: string;
}

// GitHub's characters, as the server's input check has them.
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

/**
 * The repository an "Add repository" input names, or why it cannot be added;
 * null while the input is empty, so nothing is shown yet. A github.com URL is
 * taken too. GitHub compares names case-insensitively, so a listed one in
 * another spelling is already listed.
 */
export function parseRepo(
  input: string,
  listed: string[],
): { repo: RepoRef } | { error: string } | null {
  const text = input
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/(?:\.git)?\/?$/, "");
  if (!text) return null;
  const [owner = "", name = "", ...rest] = text.split("/");
  if (rest.length || !OWNER.test(owner) || !NAME.test(name))
    return { error: "Enter a repository as owner/name, such as acme/web." };
  const repo = `${owner}/${name}`.toLowerCase();
  if (listed.some((r) => r.toLowerCase() === repo))
    return {
      error: `${owner}/${name} is already a repository of this factory.`,
    };
  return { repo: { owner, name } };
}

/** The reach line a repository adds, as the server's reachOf writes it. */
const reachLine = (repo: string) => `repository ${repo}`;

/**
 * One row per repository factory.yaml lists: whether it waits for the
 * Operator's approval, whether it can be removed (a factory keeps at least
 * one), the `verify` commands Nakara runs on its PRs and its rules.
 */
export function repoRows(
  repositories: string[],
  pendingReach: string[] | null,
  verify: Record<string, string[]> = {},
  rules: Record<string, RepoRules> = {},
) {
  const pending = new Set(pendingReach ?? []);
  return repositories.map((repo) => ({
    repo,
    pending: pending.has(reachLine(repo)),
    removable: repositories.length > 1,
    verify: verify[repo] ?? [],
    rules: rules[repo] ?? NO_RULES,
  }));
}

/** How Nakara works in a repository; null is its default. */
export interface RepoRules {
  baseBranch: string | null;
  branchName: string | null;
  /** The commands that set up a new clone; null is the runner's. */
  setup: string[] | null;
  /** Whether it is the Meta Repository, which holds the others. */
  meta: boolean;
}

/** The rules one repository's form edits; the Meta Repository is chosen for all of them. */
export type RuleInputs = Omit<RepoRules, "meta">;

/** What Nakara does without a rule, shown in the empty inputs. */
export const NO_RULES: RepoRules = {
  baseBranch: null,
  branchName: null,
  setup: null,
  meta: false,
};

/** What the rule inputs say: blank is no rule. */
export function rulesFrom(
  base: string,
  name: string,
  setup: string,
): RuleInputs {
  const commands = setup
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    baseBranch: base.trim() || null,
    branchName: name.trim() || null,
    setup: commands.length ? commands : null,
  };
}

/** The Meta Repository, or null when there is none. */
export const metaOf = (rules: Record<string, RepoRules> = {}) =>
  Object.keys(rules).find((repo) => rules[repo]?.meta) ?? null;

/** The rules after a change to one repository; a new Meta Repository replaces the last one. */
export function withRules(
  rules: Record<string, RepoRules>,
  { repo, ...change }: Partial<RepoRules> & { repo: string },
): Record<string, RepoRules> {
  const others = Object.entries(rules).map(([slug, r]) => [
    slug,
    change.meta ? { ...r, meta: false } : r,
  ]);
  return {
    ...Object.fromEntries(others),
    [repo]: { ...NO_RULES, ...rules[repo], ...change },
  };
}

/** What one save does: add a repository, remove one or change its rules. */
export type RepoChange =
  | { add: RepoRef }
  | { remove: string }
  | { rules: Partial<RepoRules> & { repo: string } };

/** The `owner/name` a change is about. */
export const repoOf = (change: RepoChange) =>
  "add" in change
    ? `${change.add.owner}/${change.add.name}`
    : "remove" in change
      ? change.remove
      : change.rules.repo;

/**
 * Whether the refusal of the failed `change` shows at `place`: under the
 * "Add repository" input (`"add"`) or under the row of an `owner/name`.
 */
export function refusedAt(
  change: RepoChange | undefined,
  place: "add" | string,
): boolean {
  if (!change) return false;
  return place === "add"
    ? "add" in change
    : !("add" in change) &&
        repoOf(change) === place &&
        !("rules" in change && change.rules.meta !== undefined);
}
