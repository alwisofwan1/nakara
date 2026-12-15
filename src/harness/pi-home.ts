// Each pi run gets its own agent directory (`pi --agent-dir`), as each codex
// run gets its own CODEX_HOME (codex-home.ts): the operator's login, custom
// models and default model, the run's MCP servers, and the item's earlier
// sessions. The operator's extensions, skills, prompts and MCP servers stay
// out, and what the agent writes there never reaches a later run; afterwards
// only the sessions come back.
//
// On the host auth.json links to the operator's: pi writes it in place under a
// lock beside the real file, so a token a run refreshes reaches the operator
// and every other run. A container cannot take that lock, so before a docker
// run the host refreshes the run's provider login when it ends within two
// hours and the container gets a copy it should not need to refresh.
import { execFile } from "node:child_process";
import {
  cp,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { onPath } from "../runner/docker.ts";

/** The guard extension every pi run loads; see pi-guard.ts. */
export const PI_GUARD = join(import.meta.dirname, "pi-guard.ts");

/** The operator's settings a run keeps: which model it uses when the agent names none. */
const KEPT_SETTINGS = [
  "defaultProvider",
  "defaultModel",
  "defaultThinkingLevel",
];

/** How long a copied login must stay valid, for a docker run that cannot refresh it. */
const MIN_EXPIRY = "2h";

const isFile = async (p: string) =>
  (await lstat(p).catch(() => null))?.isFile() ?? false;

/** Directories and regular files only: an agent's symlink is never followed or carried. */
const plain = async (src: string) => {
  const stat = await lstat(src);
  return stat.isDirectory() || stat.isFile();
};

/**
 * Where pi's code lives, for a container: the CLI script and the
 * node_modules directory holding it and its dependencies. Follows pi's
 * managed launcher (~/.pi/agent/bin/pi) to its current release.
 */
export async function piEntry(
  bin: string,
): Promise<{ cli: string; modules: string }> {
  let real = await realpath(onPath(bin));
  const text = await readFile(real, "utf8").catch(() => "");
  if (text.startsWith("#!/bin/sh") && text.includes("current-version")) {
    const agentDir = dirname(dirname(real));
    const version = (
      await readFile(join(agentDir, "install/current-version"), "utf8")
    ).trim();
    real = await realpath(
      join(agentDir, "install/releases", version, "node_modules/.bin/pi"),
    );
  }
  const at = real.lastIndexOf("/node_modules/");
  if (at < 0)
    throw new Error(
      `${bin} (${real}) is not an npm install of pi, so it cannot be mounted in a container.`,
    );
  return { cli: real, modules: real.slice(0, at + "/node_modules".length) };
}

/** The provider a run's model names (`anthropic/claude-…`), else the operator's default. */
function providerOf(
  model: string | undefined,
  settings: Record<string, unknown>,
): string | undefined {
  if (model?.includes("/")) return model.split("/")[0];
  return typeof settings.defaultProvider === "string"
    ? settings.defaultProvider
    : undefined;
}

export interface PiHome {
  path: string;
  /** Where the run's sessions are kept (`pi --session-dir`). */
  sessions: string;
  close: () => Promise<void>;
}

/**
 * A fresh agent directory for one run. `docker`: the run's container gets a
 * copy of the login, refreshed first through `piBin` on the host.
 */
export async function openPiHome(opts: {
  operatorHome: string;
  piBin: string;
  /** Where the item's pi sessions are kept between its runs. */
  sessions: string | undefined;
  mcpServers: Record<string, unknown> | undefined;
  model: string | undefined;
  docker: boolean;
}): Promise<PiHome> {
  const { operatorHome } = opts;
  const runs = `${operatorHome}.runs`;
  await mkdir(runs, { recursive: true, mode: 0o700 });
  // shortcut: a home left by a crash stays until removed by hand; sweep at startup if they pile up.
  const home = await mkdtemp(join(runs, "run-"));
  try {
    const settings = JSON.parse(
      await readFile(join(operatorHome, "settings.json"), "utf8").catch(
        () => "{}",
      ),
    ) as Record<string, unknown>;
    await writeFile(
      join(home, "settings.json"),
      JSON.stringify(
        Object.fromEntries(
          KEPT_SETTINGS.filter((k) => k in settings).map((k) => [
            k,
            settings[k],
          ]),
        ),
      ),
    );
    const models = join(operatorHome, "models.json");
    if (await isFile(models)) await copyFile(models, join(home, "models.json"));

    const auth = join(operatorHome, "auth.json");
    if (await isFile(auth)) {
      if (!opts.docker) await symlink(auth, join(home, "auth.json"));
      else {
        await refreshLogin(
          opts.piBin,
          operatorHome,
          auth,
          providerOf(opts.model, settings),
        );
        await copyFile(auth, join(home, "auth.json"));
      }
    }

    if (opts.mcpServers && Object.keys(opts.mcpServers).length)
      await writeFile(
        join(home, "mcp.json"),
        JSON.stringify({
          mcpServers: Object.fromEntries(
            Object.entries(opts.mcpServers).map(([name, server]) => [
              name,
              // Each tool its own, named mcp__<server>__<tool>, so the guard's rules see it.
              { ...(server as object), exposure: "direct" },
            ]),
          ),
        }),
        { mode: 0o600 },
      );

    const sessions = join(home, "sessions");
    if (
      opts.sessions &&
      (await lstat(opts.sessions).catch(() => null))?.isDirectory()
    )
      await cp(opts.sessions, sessions, { recursive: true, filter: plain });
    else await mkdir(sessions);
  } catch (error) {
    await rm(home, { recursive: true, force: true });
    throw error;
  }

  const sessions = join(home, "sessions");
  const close = async () => {
    try {
      if (
        opts.sessions &&
        (await lstat(sessions).catch(() => null))?.isDirectory()
      )
        await cp(sessions, opts.sessions, {
          recursive: true,
          force: true,
          filter: plain,
        });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  };
  return { path: home, sessions, close };
}

/** Refreshes an OAuth login of `provider` that ends within MIN_EXPIRY; an API key needs nothing. */
async function refreshLogin(
  piBin: string,
  operatorHome: string,
  auth: string,
  provider: string | undefined,
): Promise<void> {
  if (!provider) return;
  const entries = JSON.parse(await readFile(auth, "utf8")) as Record<
    string,
    { type?: string }
  >;
  if (entries[provider]?.type !== "oauth") return;
  // The token goes to stdout, which is dropped; only a failure is reported.
  await promisify(execFile)(
    piBin,
    [
      "auth",
      "print-bearer-token",
      "--provider",
      provider,
      "--min-expiry",
      MIN_EXPIRY,
    ],
    {
      env: { ...process.env, PI_CODING_AGENT_DIR: operatorHome },
      timeout: 60_000,
    },
  ).catch((error: { stderr?: string }) => {
    throw new Error(
      `pi could not refresh its ${provider} login: ${String(
        error.stderr ?? error,
      )
        .trim()
        .slice(-300)} Log in again with \`pi auth login ${provider}\`.`,
    );
  });
}
