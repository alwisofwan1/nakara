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
  type WorkChange,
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
  /** Whether it is the Meta Repository; absent in plans from before there was one. */
  meta?: boolean;
  /** Its folder inside the directory a run works in; its name when absent. */
  folder?: string;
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
  /** The folders of other repositories inside this one's; only the Meta Repository has any. */
  inside: string[];
  /** Whether it is the Meta Repository. */
  meta: boolean;
  /** Where work starts; null is GitHub's default branch. */
  baseBranch: string | null;
}

/**
 * Each repository with its folder: the Meta Repository first and the others
 * inside it, or all side by side without one. A name that is taken, which
 * another owner's repository may have, gets its owner in front. `kept` have
 * their folders already.
 */
function layOut(
  repositories: RepositoryRules[],
  kept: RepositoryRules[] = [],
): RepositoryRules[] {
  const meta = (kept.length ? kept : repositories).find((r) => r.meta);
  // File systems may not tell "API" from "api".
  const taken = new Set(kept.map((r) => folderOf(r).toLowerCase()));
  return repositories
    .toSorted((a, b) => Number(b === meta) - Number(a === meta))
    .map((r) => {
      const [owner, name] = r.slug.split("/");
      const at = meta && r !== meta ? `${folderOf(meta)}/` : "";
      let folder = `${at}${name}`;
      for (let n = 1; taken.has(folder.toLowerCase()); n++)
        folder = `${at}${owner}-${name}${n > 1 ? `-${n}` : ""}`;
      taken.add(folder.toLowerCase());
      return { ...r, meta: r === meta, folder };
    });
}

const folderOf = (r: Pick<RepositoryRules, "slug" | "folder">): string =>
  r.folder ?? r.slug.split("/")[1] ?? "";

/** Where a repository (owner/name) is by `rules`: its folder, and the folders inside it. */
export function placeOf(
  rules: RepositoryRules[],
  slug: string,
): { folder: string; inside: string[] } {
  const folder = folderOf(rules.find((r) => r.slug === slug) ?? { slug });
  return {
    folder,
    inside: rules
      .map(folderOf)
      .filter((f) => f.startsWith(`${folder}/`))
      .map((f) => f.slice(folder.length + 1)),
  };
}

/**
 * The repositories a run gets: all but the deferred ones, or only `onlyRepo`
 * (owner/name) when the Work Item names one, with the Meta Repository, which
 * comes first. The rest keep the definition's order.
 */
export function planRepositories(
  def: Definition,
  onlyRepo: string | null = null,
  rules: RepositoryRules[] = [],
): PlannedRepository[] {
  const bySlug = new Map(rules.map((r) => [r.slug, r]));
  return def.factory.repositories
    .filter((r) => !r.deferred)
    .map((r) => {
      const slug = `${r.owner}/${r.name}`;
      const rule = bySlug.get(slug);
      return {
        owner: r.owner,
        name: r.name,
        slug,
        ...placeOf(rules, slug),
        meta: rule?.meta ?? false,
        baseBranch: rule?.baseBranch ?? null,
      };
    })
    .filter((r) => !onlyRepo || r.slug === onlyRepo || r.meta)
    .toSorted((a, b) => Number(b.meta) - Number(a.meta));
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

/** The commands that set up a new clone of a repository, and the factory-wide default runner they run on. */
export function repositorySetup(
  def: Definition,
  repo: { owner: string; name: string },
) {
  const name = def.factory.agentDefaults.runner;
  const runner = name ? def.runners.get(name) : undefined;
  return {
    runner,
    commands: findRepository(def, repo)?.setup ?? runner?.setupCommands ?? [],
  };
}

/** The rules a factory's repositories have now, without folders. */
const rulesOf = (def: Definition): RepositoryRules[] =>
  def.factory.repositories.map((r) => ({
    slug: `${r.owner}/${r.name}`,
    baseBranch: r.baseBranch ?? null,
    branchName: r.branchName ?? null,
    meta: r.meta ?? false,
  }));

/** The rules a Conversation reads by: every repository side by side, since nobody works in them. */
export const conversationRules = (def: Definition): RepositoryRules[] =>
  layOut(rulesOf(def).map((r) => ({ ...r, meta: false })));

/** The plan a Work Item copied; null for one from before plans, or not started. */
export function planOf(
  item: Pick<WorkItem, "repository_plan">,
): ItemPlan | null {
  return item.repository_plan
    ? (JSON.parse(item.repository_plan) as ItemPlan)
    : null;
}

/** The rules a Work Item works by: those of its plan, or none without one. */
export const itemRules = (
  item: Pick<WorkItem, "repository_plan">,
): RepositoryRules[] => planOf(item)?.repositories ?? [];

/**
 * The plan a Work Item works by from now on. Before its first Foreman Turn it
 * copies the factory's rules; later only a repository added to the factory
 * since joins them. Null for an item from before plans.
 */
export function currentPlan(
  item: Pick<WorkItem, "repo" | "repository_plan" | "foreman_turns">,
  def: Definition,
): ItemPlan | null {
  const plan = planOf(item);
  if (!plan && item.foreman_turns > 0) return null;
  const kept = plan?.repositories ?? [];
  const copied = new Set(kept.map((r) => r.slug));
  const added = layOut(
    rulesOf(def).filter((r) => !copied.has(r.slug)),
    kept,
  ).filter((r) => !item.repo || r.slug === item.repo || r.meta);
  return { ...plan, repositories: [...kept, ...added] };
}

/** The branch a pull request in `repo` (owner/name) must target; null when the rules name none. */
export const requiredBase = (
  item: Pick<WorkItem, "repository_plan">,
  repo: string,
): string | null =>
  planOf(item)?.repositories.find(
    (r) => r.slug.toLowerCase() === repo.toLowerCase(),
  )?.baseBranch ?? null;

/** The rules of the repositories the item's code may be in: not the Meta Repository's, when it names another. */
const targets = (
  plan: ItemPlan | null,
  item: Pick<WorkItem, "repo">,
): RepositoryRules[] =>
  plan?.repositories.filter((r) => !item.repo || r.slug === item.repo) ?? [];

/**
 * What the Foreman must settle before code is written: null when the branch
 * is settled, or every repository gives the same one without its help.
 */
export function branchRules(
  item: Pick<WorkItem, "id" | "title" | "request" | "repo" | "repository_plan">,
  /** What humans wrote on the item since it was made. */
  messages: string[],
): BranchRules | null {
  const plan = planOf(item);
  if (!plan || plan.work) return null;
  const repositories = targets(plan, item).map((r) => ({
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
 * What the Foreman may change about where the code goes: any repository of
 * the factory and any branch of the work's own. Null for an item from before
 * plans. `item` has its first Foreman Turn behind it, or runs it now.
 */
export function workChange(
  item: Pick<
    WorkItem,
    "id" | "title" | "request" | "repo" | "repository_plan" | "foreman_turns"
  >,
  def: Definition,
  state: { messages: string[]; taken: string[]; busy: boolean },
): WorkChange | null {
  const plan = planOf(item);
  if (!plan) return null;
  const usable = new Set(planRepositories(def).map((r) => r.slug));
  const at = targets(plan, item);
  return {
    item: { id: item.id, title: item.title },
    repositories: (
      currentPlan({ ...item, repo: null }, def)?.repositories ?? []
    )
      .filter((r) => usable.has(r.slug))
      .map((r) => ({
        slug: r.slug,
        format: r.branchName ?? DEFAULT_BRANCH_NAME,
        base: r.baseBranch,
      })),
    said: [item.title, item.request, ...state.messages].join("\n"),
    current: {
      repo: plan.work?.repo ?? (at.length === 1 ? (at[0]?.slug ?? null) : null),
      branch: workBranch(item),
    },
    taken: state.taken,
    busy: state.busy,
  };
}

/** The item's columns once its code goes to `work`: a repository it did not have joins its plan. */
export function movedWork(
  item: Pick<WorkItem, "repo" | "repository_plan" | "foreman_turns">,
  def: Definition,
  work: { repo: string; branch: string },
): Pick<WorkItem, "repo" | "repository_plan"> {
  // An item of every repository keeps them all.
  const repo = item.repo && work.repo;
  const plan = currentPlan({ ...item, repo }, def);
  return { repo, repository_plan: JSON.stringify({ ...plan, work }) };
}

/**
 * The branch a Work Item's code goes on, or that of its Best-of-N attempt
 * `attempt` (#23); null while the Foreman has not settled it.
 */
export function workBranch(
  item: Pick<WorkItem, "id" | "title" | "repo" | "repository_plan">,
  attempt: number | null = null,
): string | null {
  const plan = planOf(item);
  let branch = plan?.work?.branch;
  if (!branch) {
    if (branchRules({ ...item, request: "" }, [])) return null;
    branch = branchName(
      targets(plan, item)[0]?.branchName ?? DEFAULT_BRANCH_NAME,
      item,
    );
  }
  return attempt ? `${branch}-a${attempt}` : branch;
}
