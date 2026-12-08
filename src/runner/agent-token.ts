// The GitHub token a factory's agents run with. A fine-grained token has one
// resource owner, so factories whose repositories live under different owners
// each need their own: NAKARA_AGENT_GH_TOKEN__<SLUG> when set, else the shared
// NAKARA_AGENT_GH_TOKEN, else (opt-in) the operator's own gh login. Values
// stay in the environment: callers get the source and the variable's name, and
// only agentTokenSecret hands out the value, for GH_TOKEN.
import { execFile } from "node:child_process";

import type { Store } from "../db.ts";
import type { Definition } from "../definition/load.ts";
import { readRepoStatus } from "./repos.ts";

export const SHARED_AGENT_TOKEN = "NAKARA_AGENT_GH_TOKEN";

/**
 * `own`: the factory's NAKARA_AGENT_GH_TOKEN__<SLUG>; `shared`:
 * NAKARA_AGENT_GH_TOKEN; `personal`: the operator's gh login
 * (NAKARA_ALLOW_PERSONAL_GH_TOKEN=1); `none`: docker agent runs fail closed.
 */
export type AgentTokenSource = "own" | "shared" | "personal" | "none";

/**
 * The factory's own variable: the slug upper-cased, every other character
 * than A-Z and 0-9 as `_`. Slugs are lower-case letters, digits and `-`, so
 * two slugs never share a variable, and the `__` keeps it apart from
 * NAKARA_AGENT_GH_TOKEN itself.
 */
export const factoryTokenVariable = (slug: string): string =>
  `${SHARED_AGENT_TOKEN}__${slug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

export interface AgentToken {
  source: AgentTokenSource;
  /** The variable holding the token; null for the personal login and none. */
  variable: string | null;
}

/** Where a factory's agent token comes from; never its value. */
export function agentTokenOf(
  slug: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): AgentToken {
  const own = slug ? factoryTokenVariable(slug) : undefined;
  if (own && env[own]) return { source: "own", variable: own };
  if (env[SHARED_AGENT_TOKEN])
    return { source: "shared", variable: SHARED_AGENT_TOKEN };
  return {
    source: env.NAKARA_ALLOW_PERSONAL_GH_TOKEN === "1" ? "personal" : "none",
    variable: null,
  };
}

/** The value of the factory's own or the shared token; undefined for personal and none. */
export function agentTokenSecret(
  slug: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const { variable } = agentTokenOf(slug, env);
  return variable ? env[variable] : undefined;
}

/**
 * The environment a host-side `gh` call made for the factory's work runs
 * with: its own or the shared token as GH_TOKEN. Undefined for the personal
 * opt-in, whose token is gh's own login, and for none, which keeps gh's
 * login as before per-factory tokens.
 */
export function agentGhEnv(
  slug: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const token = agentTokenSecret(slug, env);
  return token ? { GH_TOKEN: token, GITHUB_TOKEN: "" } : undefined;
}

/**
 * The environment a `gh` call that asks for the Operator's own login runs
 * with: Nakara's GH_TOKEN and GITHUB_TOKEN as they are, except one that
 * holds an agent token (any factory's own or the shared one) or the
 * foreman's, which is emptied so gh falls back to the next token or to its
 * stored login. An agent or foreman credential exported as GH_TOKEN would
 * otherwise answer for the Operator. An ambient token of anyone else stays:
 * the Operator may be logged in through it alone (as with the personal
 * opt-in), and dropping it would leave no login to read. Both variables are
 * always set, so the result depends on `env` only.
 */
export function operatorGhEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const nakara = new Set(
    Object.entries(env)
      .filter(
        ([name, value]) =>
          value &&
          (name === SHARED_AGENT_TOKEN ||
            name.startsWith(`${SHARED_AGENT_TOKEN}__`) ||
            name === "NAKARA_FOREMAN_GH_TOKEN"),
      )
      .map(([, value]) => value),
  );
  const keep = (value: string | undefined) =>
    value && !nakara.has(value) ? value : "";
  return { GH_TOKEN: keep(env.GH_TOKEN), GITHUB_TOKEN: keep(env.GITHUB_TOKEN) };
}

/** How the UI and /healthz name a source. */
export const agentTokenLabel = ({ source, variable }: AgentToken): string =>
  source === "own"
    ? `own token (${variable})`
    : source === "shared"
      ? `shared token (${SHARED_AGENT_TOKEN})`
      : source === "personal"
        ? "personal gh token (NAKARA_ALLOW_PERSONAL_GH_TOKEN=1)"
        : "none";

export interface GhResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}
/** Runs `gh` with `args`; `env` overrides Nakara's environment, e.g. GH_TOKEN. */
export type Gh = (
  args: string[],
  env?: Record<string, string>,
) => Promise<GhResult>;

export const runGh: Gh = (args, env) =>
  new Promise((resolve) => {
    execFile(
      "gh",
      args,
      {
        env: env ? { ...process.env, ...env } : process.env,
        timeout: 60_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          stdout: String(stdout),
          // A missing gh binary fails before it writes anything.
          stderr: String(stderr) || (error ? error.message : ""),
        }),
    );
  });

export interface PushAccess {
  repo: string;
  /** Whether the token can push; a repository counts only with push permission, since any token reads a public one. */
  canPush: boolean;
  /** Why not, when it can't. */
  message: string | null;
}

/**
 * Asks GitHub for each repository whether `token` can push to it; without a
 * token, gh's own login is asked. `who` names the token in the messages. The
 * token goes to gh's environment only.
 */
export function pushAccess(
  gh: Gh,
  token: string | undefined,
  who: string,
  repos: string[],
): Promise<PushAccess[]> {
  const env = token ? { GH_TOKEN: token, GITHUB_TOKEN: "" } : undefined;
  return Promise.all(
    repos.map(async (repo) => {
      const result = await gh(
        ["api", `repos/${repo}`, "--jq", ".permissions.push"],
        env,
      );
      if (result.ok)
        return result.stdout.trim() === "true"
          ? { repo, canPush: true, message: null }
          : {
              repo,
              canPush: false,
              message: `The ${who} can't push to ${repo}.`,
            };
      const notFound = /HTTP 40[34]|Not Found/i.test(result.stderr);
      return {
        repo,
        canPush: false,
        message: notFound
          ? `The ${who} can't see ${repo}.`
          : `Could not check ${repo}: ${result.stderr.trim().slice(0, 200)}`,
      };
    }),
  );
}

/**
 * What an agent reads to see CI, and the fine-grained permission that grants
 * it. Check runs have no fine-grained permission of their own: GitHub serves
 * them to a token that can read the repository, or refuses them (as on a
 * private repository).
 */
const CI_READS: {
  kind: "actions" | "statuses" | "checks";
  path: (repo: string, branch: string) => string;
  what: string;
  permission: string | null;
}[] = [
  {
    kind: "actions",
    path: (repo) => `repos/${repo}/actions/runs?per_page=1`,
    what: "workflow runs, logs and artifacts",
    permission: "Actions read",
  },
  {
    kind: "statuses",
    path: (repo, branch) =>
      `repos/${repo}/commits/${encodeURIComponent(branch)}/status`,
    what: "commit statuses",
    permission: "Commit statuses read",
  },
  {
    kind: "checks",
    path: (repo, branch) =>
      `repos/${repo}/commits/${encodeURIComponent(branch)}/check-runs?per_page=1`,
    what: "check runs",
    permission: null,
  },
];

export interface CiAccess {
  /** What the token cannot read and the permission that grants it; null when nothing the Operator can grant is missing. */
  warning: string | null;
  /** Check runs refused while workflow runs read: no permission fixes it, and agents still see GitHub Actions. */
  note: string | null;
}

/**
 * Whether `token` can read the CI of `repo` on `branch` (`gh pr checks`,
 * `gh run view`), one cheap request per kind. Only a refusal counts: any
 * other failure leaves the question open. Refused check runs alone are a
 * note, not a warning: a fine-grained token has no permission for them, and
 * with Actions read agents still read GitHub Actions results.
 */
export async function ciAccess(
  gh: Gh,
  token: string | undefined,
  repo: string,
  branch: string,
): Promise<CiAccess> {
  const env = token ? { GH_TOKEN: token, GITHUB_TOKEN: "" } : undefined;
  let refused = (
    await Promise.all(
      CI_READS.map(async (read) => {
        const result = await gh(["api", read.path(repo, branch)], env);
        return !result.ok && /HTTP 40[34]/.test(result.stderr) ? [read] : [];
      }),
    )
  ).flat();
  const actions = !refused.some((r) => r.kind === "actions");
  const checks = refused.some((r) => r.kind === "checks");
  const note =
    checks && actions
      ? `Check runs of ${repo} are not readable with a fine-grained token; agents read GitHub Actions results through the Actions API instead.`
      : null;
  if (note) refused = refused.filter((r) => r.kind !== "checks");
  if (!refused.length) return { warning: null, note };
  const permissions = refused.flatMap((r) =>
    r.permission ? [r.permission] : [],
  );
  const what = refused.map((r) => r.what);
  const warning = `The agent token can't read the ${[what.slice(0, -1).join(", "), what.at(-1)].filter(Boolean).join(" and ")} of ${repo}${
    permissions.length
      ? `: give it ${permissions.join(" and ")} on that repository.`
      : "."
  }`;
  return { warning, note };
}

/** What the last check found for a factory's agent token. */
export interface AgentTokenCheck {
  checkedAt: string;
  source: AgentTokenSource;
  /** One line per repository the token cannot push to. */
  problems: string[];
  /** One line per repository whose CI the token cannot read; missing in checks before it existed. */
  ciProblems?: string[];
  /** Repositories whose check runs only are unreadable, with the note to show; missing in checks before it existed. */
  ciNotes?: { repo: string; note: string }[];
}

const checkKey = (slug: string | undefined) =>
  `agent-token:${slug ?? "default"}`;

export function readAgentTokenCheck(
  store: Pick<Store, "getKv">,
  slug: string | undefined,
): AgentTokenCheck | null {
  const value = store.getKv(checkKey(slug));
  return value ? JSON.parse(value) : null;
}

/**
 * Whether the token a factory's agent containers get can push to each of its
 * repositories, recorded for the UI and /healthz. A factory without docker
 * runners gives agents no token, and one with none fails closed, so neither
 * is asked about.
 */
export async function checkAgentToken(
  store: Pick<Store, "getKv" | "setKv">,
  slug: string | undefined,
  def: Definition,
  gh: Gh = runGh,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const token = agentTokenOf(slug, env);
  const docker = [...def.runners.values()].some(
    (r) => r.platform?.linux?.dockerImage,
  );
  const repos = def.factory.repositories
    .filter((r) => !r.deferred)
    .map((r) => `${r.owner}/${r.name}`);
  const asked = docker && token.source !== "none" && repos.length > 0;
  const secret = agentTokenSecret(slug, env);
  const access = asked
    ? await pushAccess(
        gh,
        secret,
        token.source === "personal" ? "personal gh token" : "agent token",
        repos,
      )
    : [];
  // CI only where the token reaches the repository and its default branch is
  // known from the repository check; the personal login reads what you can.
  const ci =
    token.source === "personal"
      ? []
      : await Promise.all(
          access.map(async (r) => {
            const branch = readRepoStatus(store, r.repo)?.defaultBranch;
            return {
              repo: r.repo,
              ...(r.canPush && branch
                ? await ciAccess(gh, secret, r.repo, branch)
                : { warning: null, note: null }),
            };
          }),
        );
  const check: AgentTokenCheck = {
    checkedAt: new Date().toISOString(),
    source: token.source,
    problems: access.flatMap((r) => (r.message ? [r.message] : [])),
    ciProblems: ci.flatMap((c) => (c.warning ? [c.warning] : [])),
    ciNotes: ci.flatMap(({ repo, note }) => (note ? [{ repo, note }] : [])),
  };
  store.setKv(checkKey(slug), JSON.stringify(check));
}

/** The write-access warnings of the last check, while the source it checked is still the one in use. */
export function agentTokenWarnings(
  store: Pick<Store, "getKv">,
  slug: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const check = readAgentTokenCheck(store, slug);
  if (!check || check.source !== agentTokenOf(slug, env).source) return [];
  const agents = `Agents of ${slug ?? "this factory"}`;
  return [
    ...check.problems.map(
      (problem) =>
        `${problem} ${agents} could not push branches or open pull requests there.`,
    ),
    ...(check.ciProblems ?? []).map(
      (problem) => `${problem} ${agents} cannot see why its checks fail.`,
    ),
  ];
}

/** The CI notes of the last check by repository, while the source it checked is still the one in use: shown, but no warning. */
export function agentTokenNotes(
  store: Pick<Store, "getKv">,
  slug: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Map<string, string> {
  const check = readAgentTokenCheck(store, slug);
  if (!check || check.source !== agentTokenOf(slug, env).source)
    return new Map();
  return new Map((check.ciNotes ?? []).map(({ repo, note }) => [repo, note]));
}
