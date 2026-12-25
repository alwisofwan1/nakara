// How Nakara works in each repository of a factory: which ones a run gets,
// the folder each is in, the branch the work goes on and how a clone is set
// up. The workspace, the prompts, the push check and the run diff ask here and
// decide none of it themselves (ADR 0008, docs/specs/meta-repositories.md).
import type { WorkItem } from "../db.ts";
import type { Definition } from "../definition/load.ts";

type FactoryRepository = Definition["factory"]["repositories"][number];

export interface PlannedRepository {
  owner: string;
  name: string;
  /** owner/name */
  slug: string;
  /** Its folder inside the directory a run works in. */
  folder: string;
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
): PlannedRepository[] {
  return def.factory.repositories
    .filter((r) => !r.deferred)
    .map((r) => ({
      owner: r.owner,
      name: r.name,
      slug: `${r.owner}/${r.name}`,
      folder: repositoryFolder(r),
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

/** The branch a Work Item's implement works on, or that of its Best-of-N attempt `attempt` (#23). */
export function workBranch(
  item: Pick<WorkItem, "id" | "title">,
  attempt: number | null = null,
): string {
  const branch = `nakara/${item.id}-${titleSlug(item.title)}`;
  return attempt ? `${branch}-a${attempt}` : branch;
}

function titleSlug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "work"
  );
}
