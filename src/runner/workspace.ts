// Each work item gets a directory with its own clone of every factory
// repository, sharing the objects of a private cache (a bare clone only the
// host's fetch writes, mounted read-only into containers). Agents work there on
// the host (local runner, not a sandbox) or in a container (runner with a
// dockerImage, see docker.ts). Host git never runs in an item's clone, which
// the agent controls, config and hooks included. Nakara's own files for the
// item sit beside that directory, never inside an agent mount (ADR 0003).
import { MAX_ATTEMPTS } from "../db/attempts.ts";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  appendFile,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

import type { Definition } from "../definition/load.ts";
import type { AgentType } from "../domain/policy.ts";
import {
  conversationRules,
  type PlannedRepository,
  planRepositories,
  repositorySetup,
  type RepositoryRules,
} from "../domain/repository-plan.ts";
import {
  containerHome,
  DEFAULT_EGRESS_ALLOW,
  dockerize,
  type DockerSpec,
  ensureEgress,
} from "./docker.ts";
import { hostEnv } from "./env.ts";
import { excludeProof } from "./evidence.ts";
import { assertPlainDir } from "./plain-dir.ts";

const exec = promisify(execFile);
const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

export interface Workspace {
  root: string;
  /** Nakara-private files (prompts, MCP config, logs, actions, diffs); outside every agent mount. */
  internal: string;
  repos: {
    slug: string;
    path: string;
    /** The repository's cache, read-only to agents. */
    bare: string;
    /** Nakara's own object directory for the item's snapshots. */
    objects: string;
    /** Where work starts: the rules' base branch, or GitHub's default branch. */
    baseBranch: string;
    /** Whether the rules name it, so pull requests must target it. */
    baseRequired: boolean;
    /** Whether it is the Meta Repository, whose folder holds the others. */
    meta?: boolean;
    /** The folders of other repositories inside its clone. */
    inside?: string[];
    /** The directory a run works in, which holds the clone. */
    root?: string;
  }[];
  /** The setup commands that failed when the clones were made. */
  setupFailures?: SetupFailure[];
}

export interface SetupFailure {
  /** owner/name */
  slug: string;
  command: string;
  /** The last line it wrote, or why it stopped. */
  error: string;
}

/** Agents that judge work: an agent that built it must not instruct them. */
const JUDGES: ReadonlySet<AgentType> = new Set([
  "REVIEW",
  "VERIFY",
  "SCORE",
  "PICK",
]);

/**
 * The Meta Repository's clone, where an agent of `type` starts so that it
 * works by the project's instructions; null when it starts in the item's
 * directory: without a Meta Repository, and for those that judge work.
 */
export const startsInMeta = (
  ws: Pick<Workspace, "repos">,
  type: AgentType,
): string | null =>
  JUDGES.has(type) ? null : (ws.repos.find((r) => r.meta)?.path ?? null);

/** `env` is added to Nakara's environment, e.g. a GH_TOKEN; it never reaches argv. */
export async function run(
  cmd: string,
  args: string[],
  cwd?: string,
  timeoutMs = 600_000,
  env?: Record<string, string>,
): Promise<string> {
  const { stdout } = await exec(cmd, args, {
    cwd,
    ...(env && { env: { ...process.env, ...env } }),
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

/** Where an item's internal files live: beside its directory, so no agent mount includes it. */
export const internalDir = (workDir: string, itemId: number) =>
  join(workDir, `item-${itemId}.nakara`);

/**
 * The directory an item's runs work in: `item-<id>`, or for a Best-of-N
 * attempt (#23) its own `item-<id>.a<k>` beside it, so no run mounts
 * another attempt's clones or container home.
 */
export const itemRoot = (
  workDir: string,
  itemId: number,
  attempt: number | null = null,
) => join(workDir, attempt ? `item-${itemId}.a${attempt}` : `item-${itemId}`);

/** Where an item's clone of a repository, its cache and its snapshot objects are. */
export const repoPaths = (
  dirs: { workDir: string; repoCacheDir: string },
  itemId: number,
  owner: string,
  name: string,
  attempt: number | null = null,
  /** Its folder by the item's plan (placeOf). */
  folder = name,
) => ({
  root: itemRoot(dirs.workDir, itemId, attempt),
  path: join(itemRoot(dirs.workDir, itemId, attempt), folder),
  bare: join(dirs.repoCacheDir, owner, `${name}.git`),
  objects: join(internalDir(dirs.workDir, itemId), "objects", name),
});

const { O_APPEND, O_CREAT, O_NOFOLLOW, O_RDONLY, O_TRUNC, O_WRONLY } =
  constants;

/** Write an internal file; a symlink in its place is an error, never followed. */
export const writeInternal = (path: string, data: string, mode = 0o644) =>
  writeFile(path, data, {
    flag: O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW,
    mode,
  });

/** Append to an internal file without following a symlink. */
export const appendInternal = (path: string, data: string) =>
  appendFile(path, data, { flag: O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW });

/** Open an internal file for appending (a run log) without following a symlink. */
export const openInternal = (path: string) =>
  open(path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW);

/**
 * Where a factory's Foreman answers in a Conversation: `root`, the read-only
 * checkouts it reads, is the factory's and cached across its Conversations
 * (it answers one at a time); `internal`, which only Nakara writes (prompts,
 * logs, its session home), is the Conversation's.
 */
export const conversationDirs = (
  workDir: string,
  conversationId: number,
  factoryId: number,
) => {
  const dir = join(workDir, "conversations");
  return {
    root: join(dir, `factory-${factoryId}`, "root"),
    internal: join(dir, `${conversationId}-${factoryId}`, "internal"),
  };
};

/** `path` resolved, if it is a file inside `dir`; null otherwise. */
export async function fileInside(
  dir: string,
  path: string,
): Promise<string | null> {
  try {
    const real = await realpath(path);
    const rel = relative(await realpath(dir), real);
    const outside = rel === ".." || rel.startsWith(`..${sep}`);
    return rel && !outside && !isAbsolute(rel) ? real : null;
  } catch {
    return null;
  }
}

/**
 * `path` resolved, if it is a file inside the item's internal directory;
 * null otherwise, so the UI never serves a file elsewhere on the host.
 */
export async function internalFile(
  workDir: string,
  itemId: number,
  path: string,
): Promise<string | null> {
  return fileInside(internalDir(workDir, itemId), path);
}

/** Read an internal file, or null when it is missing or not inside the item's internal directory. */
export async function readInternal(
  workDir: string,
  itemId: number,
  path: string,
): Promise<string | null> {
  const real = await internalFile(workDir, itemId, path);
  return real
    ? readFile(real, { encoding: "utf8", flag: O_RDONLY | O_NOFOLLOW }).catch(
        () => null,
      )
    : null;
}

const locks = new Map<string, Promise<unknown>>();
/** Serialize operations on one path: a cache's fetches, an item clone's creation. */
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

export async function ensureBareClone(
  cacheDir: string,
  owner: string,
  name: string,
  /**
   * Reuse the cache as is when it was fetched within this many ms (#168: a
   * Conversation Turn). Omitted: always fetch, as work on code needs.
   */
  freshMs?: number,
): Promise<{ path: string; defaultBranch: string; fetched: boolean }> {
  const path = join(cacheDir, owner, `${name}.git`);
  // When the cache was last fetched, and its default branch then.
  const marker = join(path, "nakara-fetched");
  return withLock(path, async () => {
    if (freshMs !== undefined && (await exists(path))) {
      const last = await readFile(marker, "utf8").catch(() => "");
      const [at, branch] = last.split("\n");
      if (branch && Date.now() - Number(at) < freshMs)
        return { path, defaultBranch: branch, fetched: false };
    }
    if (!(await exists(path))) {
      await mkdir(join(cacheDir, owner), { recursive: true });
      await run("gh", [
        "repo",
        "clone",
        `${owner}/${name}`,
        path,
        "--",
        "--bare",
        "--quiet",
      ]);
      await run(
        "git",
        [
          "config",
          "remote.origin.fetch",
          "+refs/heads/*:refs/remotes/origin/*",
        ],
        path,
      );
    }
    // Item clones borrow its objects, so gc must never prune one.
    await run(
      "git",
      ["-c", "gc.pruneExpire=never", "fetch", "--prune", "--quiet", "origin"],
      path,
    );
    const head = await run(
      "git",
      ["ls-remote", "--symref", "origin", "HEAD"],
      path,
    );
    const defaultBranch =
      /ref: refs\/heads\/(\S+)\s+HEAD/.exec(head)?.[1] ?? "main";
    await writeFile(marker, `${Date.now()}\n${defaultBranch}`);
    return { path, defaultBranch, fetched: true };
  });
}

/**
 * Nakara's cache of a repository, holding commit `sha` of GitHub: a head
 * pushed after the last fetch, or on a fork's branch, is fetched by its SHA.
 */
export async function cacheWithCommit(
  cacheDir: string,
  owner: string,
  name: string,
  sha: string,
  freshMs?: number,
): Promise<string> {
  // Never an option or a ref name to git.
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha))
    throw new Error(`"${sha.slice(0, 80)}" is not a commit id`);
  const { path } = await ensureBareClone(cacheDir, owner, name, freshMs);
  await run("git", ["cat-file", "-e", `${sha}^{commit}`], path).catch(() =>
    run(
      "git",
      ["-c", "gc.pruneExpire=never", "fetch", "--quiet", "origin", sha],
      path,
    ),
  );
  return path;
}

/**
 * Clone the cache into `path`: made in a directory Nakara owns, then moved
 * into place, so host git never runs in agent-writable files. Its objects stay
 * in the cache (alternates), so a clone costs little disk; its origin is the
 * cache's, so agents push to GitHub as before.
 */
async function cloneFromCache(
  cache: string,
  baseBranch: string,
  staging: string,
  path: string,
  /** Folders of other repositories that will be inside it. */
  inside: readonly string[] = [],
): Promise<void> {
  await initFromCache(cache, staging);
  await run(
    "git",
    ["checkout", "--quiet", "--detach", `origin/${baseBranch}`],
    staging,
  );
  if (inside.length) await excludeProof(staging, inside);
  await rename(staging, path);
}

/** The branch work in `repo` starts from, checked to exist when the rules name it. */
export async function baseOf(
  repo: { slug: string; baseBranch: string | null },
  cache: { path: string; defaultBranch: string },
): Promise<string> {
  const { slug, baseBranch } = repo;
  if (baseBranch === null) return cache.defaultBranch;
  await run(
    "git",
    ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${baseBranch}`],
    cache.path,
  ).catch(() => {
    throw new Error(
      `The base branch "${baseBranch}" of ${slug} does not exist on GitHub. Create it, or change it on the factory's Settings page.`,
    );
  });
  return baseBranch;
}

/** A new repository in `staging` with the cache's objects, origin and remote branches; nothing checked out. */
export async function initFromCache(
  cache: string,
  staging: string,
): Promise<void> {
  await rm(staging, { recursive: true, force: true });
  await run("git", ["init", "--quiet", staging]);
  await writeFile(
    join(staging, ".git", "objects", "info", "alternates"),
    `${join(cache, "objects")}\n`,
  );
  const url = await run("git", ["config", "--get", "remote.origin.url"], cache);
  await run("git", ["remote", "add", "origin", url], staging);
  await run(
    "git",
    ["fetch", "--quiet", cache, "+refs/remotes/origin/*:refs/remotes/origin/*"],
    staging,
  );
}

/**
 * Whether `r`'s clone is in place. With a Meta Repository its folder and what
 * is inside it are the agent's to change, and the repository may have
 * something of its own where a clone goes, so both are checked.
 */
async function cloned(
  root: string,
  path: string,
  r: PlannedRepository,
): Promise<boolean> {
  const inner = r.folder.includes("/");
  if (!inner && !r.meta) return exists(path);
  if (inner) await assertPlainDir(root, dirname(path));
  const at = await lstat(path).catch(() => null);
  if (!at) return false;
  const git = await lstat(join(path, ".git")).catch(() => null);
  if (at.isDirectory() && git?.isDirectory()) return true;
  throw new Error(
    inner
      ? `The Meta Repository has a file, folder or submodule "${r.folder.split("/")[1]}" of its own, where the clone of ${r.slug} goes. Remove it there, or take ${r.slug} out of this factory.`
      : `${path} is not a clone of ${r.slug} any more.`,
  );
}

export async function prepareWorkspace(
  def: Definition,
  itemId: number,
  dirs: { workDir: string; repoCacheDir: string },
  onlyRepo: string | null,
  claudeBin = "claude",
  /** The Best-of-N attempt (#23) the run works on; null for the item's own clones. */
  attempt: number | null = null,
  /** The rules the item works by (itemRules). */
  rules: RepositoryRules[] = [],
): Promise<Workspace> {
  const root = itemRoot(dirs.workDir, itemId, attempt);
  const internal = internalDir(dirs.workDir, itemId);
  await mkdir(root, { recursive: true });
  await mkdir(join(internal, "logs"), { recursive: true });

  const repos: Workspace["repos"] = [];
  const setupFailures: SetupFailure[] = [];
  // The Meta Repository comes first: the others go inside it.
  for (const r of planRepositories(def, onlyRepo, rules)) {
    const { path, objects } = repoPaths(
      dirs,
      itemId,
      r.owner,
      r.name,
      attempt,
      r.folder,
    );
    const key = `${r.folder.replaceAll("/", "-")}${attempt ? `.a${attempt}` : ""}`;
    const setupFile = join(internal, `setup-${key}.json`);
    const bare = await ensureBareClone(dirs.repoCacheDir, r.owner, r.name);
    const baseBranch = await baseOf(r, bare);
    // The agent and foreman runners may prepare one item at once.
    await withLock(path, async () => {
      if (await cloned(root, path, r)) return;
      await cloneFromCache(
        bare.path,
        baseBranch,
        join(internal, `clone-${key}`),
        path,
        r.inside,
      );
      const failed = await runSetup(
        def,
        r,
        path,
        root,
        internal,
        [bare.path],
        claudeBin,
      );
      await writeInternal(setupFile, JSON.stringify(failed));
    });
    // Every later run is told too: the clone stays as its setup left it.
    setupFailures.push(
      ...(JSON.parse(
        await readFile(setupFile, "utf8").catch(() => "[]"),
      ) as SetupFailure[]),
    );
    // Also for clones made before proof existed. A clone that cannot take it
    // still runs; the agent is told not to commit the proof either way.
    await excludeProof(path, r.inside).catch(() => undefined);
    repos.push({
      slug: r.slug,
      path,
      bare: bare.path,
      objects,
      baseBranch,
      baseRequired: r.baseBranch !== null,
      meta: r.meta,
      inside: r.inside,
      root,
    });
  }
  return { root, internal, repos, setupFailures };
}

/** The container an agent on `runner` works in, or undefined for the host. */
export async function dockerSpec(
  def: Definition,
  runner: string | undefined,
  ws: Workspace,
  /** Hosts this run may reach beyond the runner's list: a Conversation's Connectors (#188). */
  extraAllow: readonly string[] = [],
): Promise<DockerSpec | undefined> {
  const r = runner ? def.runners.get(runner) : undefined;
  const image = r?.platform?.linux?.dockerImage;
  if (!image) return undefined;
  // The definition is mounted read-only: agent prompts point at its skill files.
  // The caches are too: clones read their objects through alternates.
  return {
    image,
    mounts: [ws.root],
    readOnly: [def.root, ...ws.repos.map((x) => x.bare)],
    shape: r.instanceShape,
    home: await containerHome(ws.root),
    egress: await ensureEgress(
      [
        ...new Set([
          ...(r.egress?.allow ?? DEFAULT_EGRESS_ALLOW),
          ...extraAllow,
        ]),
      ],
      image,
    ),
  };
}

/** The last line a failed command wrote, short enough to show. */
function setupError(error: unknown): string {
  const e = error as { stderr?: string; killed?: boolean; message?: string };
  if (e.killed) return "it ran longer than 30 minutes";
  const line = (e.stderr || e.message || String(error))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  return (line ?? "failed").slice(0, 300);
}

/** Set up a new clone; a command that fails is returned, and the next one still runs. */
async function runSetup(
  def: Definition,
  repo: PlannedRepository,
  repoPath: string,
  root: string,
  internal: string,
  caches: string[],
  claudeBin: string,
): Promise<SetupFailure[]> {
  const failures: SetupFailure[] = [];
  const { runner, commands } = repositorySetup(def, repo);
  const image = runner?.platform?.linux?.dockerImage;
  for (const command of commands) {
    try {
      if (image) {
        const spec = {
          image,
          mounts: [root],
          readOnly: caches,
          shape: runner?.instanceShape,
          home: await containerHome(root),
          egress: await ensureEgress(
            runner?.egress?.allow ?? DEFAULT_EGRESS_ALLOW,
            image,
          ),
        };
        const c = dockerize(
          spec,
          claudeBin,
          repoPath,
          ["bash", "-lc", command],
          {},
        );
        await exec(c.cmd, c.args, {
          env: c.env,
          timeout: 1_800_000,
          maxBuffer: 16 * 1024 * 1024,
        });
      } else
        await exec("bash", ["-lc", command], {
          cwd: repoPath,
          env: hostEnv(),
          timeout: 1_800_000,
          maxBuffer: 16 * 1024 * 1024,
        });
    } catch (error) {
      await appendInternal(
        join(internal, "logs", "setup.log"),
        `[${repo.slug}] $ ${command}\n${String(error)}\n`,
      );
      failures.push({ slug: repo.slug, command, error: setupError(error) });
    }
  }
  return failures;
}

/** Remove an item's clones and container home once it is complete or cancelled; logs stay for the UI. */
export async function removeWorkspace(
  itemId: number,
  dirs: { workDir: string },
) {
  const root = join(dirs.workDir, `item-${itemId}`);
  // A plain delete: rm never follows the symlinks an agent left in there.
  await rm(root, { recursive: true, force: true });
  await rm(`${root}.home`, { recursive: true, force: true });
  // A verify's checkout (runner/verify.ts), when one was cut short.
  await rm(`${root}.verify`, { recursive: true, force: true });
  // Best-of-N attempts (#23): their clones, homes and verify checkouts.
  for (let k = 1; k <= MAX_ATTEMPTS; k++) await removeAttempt(itemId, k, dirs);
}

/** Remove a Best-of-N attempt's clones, container home and verify checkout (#23). */
export async function removeAttempt(
  itemId: number,
  attempt: number,
  dirs: { workDir: string },
) {
  const root = itemRoot(dirs.workDir, itemId, attempt);
  for (const end of ["", ".home", ".verify"])
    await rm(`${root}${end}`, { recursive: true, force: true });
}

/**
 * Checkouts of the factory's repositories at their base branch under
 * `root`, for a Conversation Turn (ADR 0007), refreshed from the cache on
 * each call. Only Nakara writes them: the turn's container mounts `root`
 * read-only, so host git never runs in files an agent could change.
 * A repository that cannot be read is left out and named in `skipped`; it
 * throws only when none can be read.
 */
export async function readOnlyCheckouts(
  def: Definition,
  dirs: { repoCacheDir: string },
  root: string,
  internal: string,
  /** Reuse a cache fetched within this many ms (#168); see ensureBareClone. */
  freshMs?: number,
): Promise<
  Workspace["repos"] & {
    fetched?: boolean;
    skipped?: { repo: string; reason: string }[];
  }
> {
  await mkdir(root, { recursive: true });
  await mkdir(internal, { recursive: true });
  // Each repository on its own, at the same time.
  const planned = planRepositories(def, null, conversationRules(def));
  const settled = await Promise.allSettled(
    planned.map((r) => readOnlyCheckout(r, dirs, root, internal, freshMs)),
  );
  const checked = settled.flatMap((s) =>
    s.status === "fulfilled" ? [s.value] : [],
  );
  const failures = settled.flatMap((s, i) =>
    s.status === "rejected"
      ? [{ repo: planned[i]?.slug ?? "", error: s.reason as unknown }]
      : [],
  );
  if (failures[0] && !checked.length) throw failures[0].error;
  return Object.assign(
    checked.map((c) => c.repo),
    {
      fetched: checked.some((c) => c.fetched),
      skipped: failures.map(({ repo, error }) => ({
        repo,
        reason: setupError(error),
      })),
    },
  );
}

async function readOnlyCheckout(
  r: PlannedRepository,
  dirs: { repoCacheDir: string },
  root: string,
  internal: string,
  freshMs: number | undefined,
): Promise<{ repo: Workspace["repos"][number]; fetched: boolean }> {
  {
    const bare = await ensureBareClone(
      dirs.repoCacheDir,
      r.owner,
      r.name,
      freshMs,
    );
    const baseBranch = await baseOf(r, bare);
    const path = join(root, r.folder);
    await withLock(path, async () => {
      if (!(await exists(path))) {
        await cloneFromCache(
          bare.path,
          baseBranch,
          join(internal, `clone-${r.folder}`),
          path,
        );
        return;
      }
      await run(
        "git",
        [
          "fetch",
          "--quiet",
          bare.path,
          "+refs/remotes/origin/*:refs/remotes/origin/*",
        ],
        path,
      );
      await run(
        "git",
        ["checkout", "--quiet", "--force", "--detach", `origin/${baseBranch}`],
        path,
      );
    });
    return {
      repo: {
        slug: r.slug,
        path,
        bare: bare.path,
        objects: join(path, ".git", "objects"),
        baseBranch,
        baseRequired: r.baseBranch !== null,
      },
      fetched: bare.fetched,
    };
  }
}
