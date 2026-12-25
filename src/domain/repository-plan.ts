// How Nakara works in each repository of a factory: which ones a run gets,
// the folder each is in, the branch the work goes on and how a clone is set
// up. The workspace, the prompts, the push check and the run diff ask here and
// decide none of it themselves (ADR 0008, docs/specs/meta-repositories.md).
import type { WorkItem } from "../db.ts";
import type { Definition } from "../definition/load.ts";
import {
  type BranchRules,
  branchName,
  DEFAULT_BRANCH_NAME,
  needsInput,
} from "./branch-name.ts";

type FactoryRepository = Definition["factory"]["repositories"][number];

/** What factory.yaml says about working in one repository (CONTEXT.md: Repository Rules). */
export interface RepositoryRules {
  /** owner/name */
  slug: string;
  /** Where work starts and pull requests go; null is GitHub's default branch. */
  baseBranch: string | null;
  /** The branch name format (branch-name.ts); null is Nakara's own. */
  branchName: string | null;
}

/** What a Work Item copies when it starts, so later rules leave it alone. */
export interface ItemPlan {
  repositories: RepositoryRules[];
  /** The repository and branch of its code, once the Foreman settled them. */
  work?: { repo: string; branch: string };
}

export interface PlannedRepository {
  owner: string;
  name: string;
  /** owner/name */
  slug: string;
  /** Its folder inside the directory a run works in. */
  folder: string;
  /** Where work starts; null is GitHub's default branch. */
  baseBranch: string | null;
}

/** The folder of a repository inside the directory a run works in. */
export const repositoryFolder = (repo: { name: string }): string => repo.name;

/**
 * The repositories a run gets, in the definition's order: all but the
 * deferred ones, or only `onlyRepo` (owner/name) when the Work Item names one.
 */
export function planRepositories(
  def: Definition,
  onlyRepo: string | null = null,
  rules: RepositoryRules[] = [],
): PlannedRepository[] {
  const bases = new Map(rules.map((r) => [r.slug, r.baseBranch]));
  return def.factory.repositories
    .filter((r) => !r.deferred)
    .map((r) => ({
      owner: r.owner,
      name: r.name,
      slug: `${r.owner}/${r.name}`,
      folder: repositoryFolder(r),
      baseBranch: bases.get(`${r.owner}/${r.name}`) ?? null,
    }))
    .filter((r) => !onlyRepo || r.slug === onlyRepo);
}

/** A repository of the definition by owner and name, which GitHub compares without case. */
export function findRepository(
  def: Definition,
  { owner, name }: { owner: string; name: string },
): FactoryRepository | undefined {
  return def.factory.repositories.find(
    (r) =>
      r.owner.toLowerCase() === owner.toLowerCase() &&
      r.name.toLowerCase() === name.toLowerCase(),
  );
}

/** The commands that set up a new clone, and the factory-wide default runner they run on. */
export function repositorySetup(def: Definition) {
  const name = def.factory.agentDefaults.runner;
  const runner = name ? def.runners.get(name) : undefined;
  return { runner, commands: runner?.setupCommands ?? [] };
}

/** The rules a factory's repositories have now. */
export const rulesOf = (def: Definition): RepositoryRules[] =>
  def.factory.repositories.map((r) => ({
    slug: `${r.owner}/${r.name}`,
    baseBranch: r.baseBranch ?? null,
    branchName: r.branchName ?? null,
  }));

/** The plan a Work Item copies when its first Foreman Turn starts. */
export const newPlan = (
  def: Definition,
  item: Pick<WorkItem, "repo">,
): ItemPlan => ({
  repositories: rulesOf(def).filter((r) => !item.repo || r.slug === item.repo),
});

/** The plan a Work Item copied; null for one from before plans, or not started. */
export function planOf(
  item: Pick<WorkItem, "repository_plan">,
): ItemPlan | null {
  return item.repository_plan
    ? (JSON.parse(item.repository_plan) as ItemPlan)
    : null;
}

/**
 * The rules a Work Item works by: those it copied, and for a repository added
 * to the factory since, the ones it has now. None without a plan.
 */
export function itemRules(
  item: Pick<WorkItem, "repository_plan">,
  def: Definition,
): RepositoryRules[] {
  const plan = planOf(item);
  if (!plan) return [];
  const copied = new Set(plan.repositories.map((r) => r.slug));
  return [
    ...plan.repositories,
    ...rulesOf(def).filter((r) => !copied.has(r.slug)),
  ];
}

/** The branch a pull request in `repo` (owner/name) must target; null when the rules name none. */
export const requiredBase = (
  item: Pick<WorkItem, "repository_plan">,
  repo: string,
): string | null =>
  planOf(item)?.repositories.find(
    (r) => r.slug.toLowerCase() === repo.toLowerCase(),
  )?.baseBranch ?? null;

/**
 * What the Foreman must settle before code is written: null when the branch
 * is settled, or every repository gives the same one without its help.
 */
export function branchRules(
  item: Pick<WorkItem, "id" | "title" | "request" | "repository_plan">,
  /** What humans wrote on the item since it was made. */
  messages: string[],
): BranchRules | null {
  const plan = planOf(item);
  if (!plan || plan.work) return null;
  const repositories = plan.repositories.map((r) => ({
    slug: r.slug,
    format: r.branchName ?? DEFAULT_BRANCH_NAME,
  }));
  const formats = new Set(repositories.map((r) => r.format));
  if (formats.size <= 1 && ![...formats].some(needsInput)) return null;
  return {
    item: { id: item.id, title: item.title },
    repositories,
    said: [item.title, item.request, ...messages].join("\n"),
  };
}

/**
 * The branch a Work Item's code goes on, or that of its Best-of-N attempt
 * `attempt` (#23); null while the Foreman has not settled it.
 */
export function workBranch(
  item: Pick<WorkItem, "id" | "title" | "repository_plan">,
  attempt: number | null = null,
): string | null {
  const plan = planOf(item);
  let branch = plan?.work?.branch;
  if (!branch) {
    if (branchRules({ ...item, request: "" }, [])) return null;
    branch = branchName(
      plan?.repositories[0]?.branchName ?? DEFAULT_BRANCH_NAME,
      item,
    );
  }
  return attempt ? `${branch}-a${attempt}` : branch;
}
