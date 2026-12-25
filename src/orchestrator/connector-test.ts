// A Connector's Test (#243, slice 1): the read-only gate, run once in the
// Foreman's sandbox on the egress the turn would get, lists what the
// Connector serves and exits. No model runs, so a Test costs nothing.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { Config } from "../config.ts";
import { type Definition, SECRET_REF } from "../definition/load.ts";
import type { GateList } from "../mcp/read-only-gate.ts";
import { dockerize } from "../runner/docker.ts";
import { dockerSpec } from "../runner/workspace.ts";
import { pickSecrets } from "../secrets.ts";
import { MCP_GATE } from "./conversation-connectors.ts";
import { resolveMcp } from "./run-support.ts";

const exec = promisify(execFile);

const NAKARA_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MCP_CODE = ["src", "node_modules", "package.json"]
  .map((p) => join(NAKARA_ROOT, p))
  .filter((p) => existsSync(p));

/** How long a Test may take, start to answer. */
export const TEST_TIMEOUT_MS = 30_000;

/** The Connector a Test reads: as factory.yaml has it, or as the add form drafts it. */
export interface TestTarget {
  name: string;
  server:
    | { command: string; args?: string[]; env?: Record<string, string> }
    | { url: string; headers?: Record<string, string> };
  tools: string[];
  hosts: string[];
}

/** A Test's answer, kept as the Connector's last read. */
export type ConnectorTest = GateList & {
  at: string;
  test: true;
  ms: number;
  /** Why it failed, in the Operator's words; absent when it passed or no reading fits. */
  explain?: string;
};

const secretNames = (server: unknown) => [
  ...new Set(
    [...JSON.stringify(server).matchAll(SECRET_REF)]
      .map((m) => m[1] ?? "")
      .filter(Boolean),
  ),
];

/** A failed Test's error in the Operator's words, or undefined when none fits. */
export function explainConnectorError(
  error: string,
  target: Pick<TestTarget, "server" | "hosts">,
): string | undefined {
  const sandbox = /^the Foreman's sandbox could not start \((.*)\)$/s.exec(
    error,
  );
  if (sandbox) return `The Foreman's sandbox could not start: ${sandbox[1]}`;
  if (/^Docker is not available|^A Connector is read only from/.test(error))
    return error;
  const missing = /secrets? (.+?) not in /.exec(error);
  if (missing)
    return `The secret ${missing[1]} is missing: paste its value and save it.`;
  const spawn = /spawn (\S+) ENOENT/.exec(error);
  if (spawn) return `The command ${spawn[1]} is not in the runner image.`;
  const host = "url" in target.server ? URL.parse(target.server.url) : null;
  if (/\b401\b|unauthori[sz]ed|invalid[_ ]token/i.test(error))
    return `The server answered 401${host ? ` from ${host.hostname}` : ""}: check the token.`;
  if (/not on the egress allowlist|\b403\b.*proxy|proxy.*\b403\b/i.test(error))
    return `A host it calls is not allowed: add it to the Connector's hosts${target.hosts.length ? ` (allowed: ${target.hosts.join(", ")})` : ""}.`;
  if (/\b403\b|forbidden/i.test(error))
    return `The server answered 403${host ? ` from ${host.hostname}` : ""}: the token lacks a permission.`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(error))
    return `${host ? host.hostname : "Its host"} could not be found.`;
  if (/did not answer within/.test(error)) return error;
  return undefined;
}

const failed = (
  target: TestTarget,
  started: number,
  error: string,
): ConnectorTest => ({
  connector: target.name,
  offered: [],
  withheld: [],
  served: [],
  error: error.slice(0, 1000),
  explain: explainConnectorError(error, target),
  at: new Date().toISOString(),
  test: true,
  ms: Date.now() - started,
});

/**
 * Tests `target` in the Foreman's sandbox: starts it, lists its tools and
 * says which the gate would offer. Never throws: a failure is the answer.
 * `redact` receives each secret value before it is used, for the log.
 */
export async function testConnector(
  def: Definition,
  config: Pick<Config, "secretsPath" | "workDir" | "containerClaudeBin">,
  target: TestTarget,
  redact: (value: string) => void = () => {},
  /** Refreshes its OAuth sign-in when due, on the host (#243). */
  refresh: () => Promise<void> = async () => {},
): Promise<ConnectorTest> {
  const started = Date.now();
  let secrets: Record<string, string>;
  try {
    await refresh();
    secrets = await pickSecrets(config.secretsPath, secretNames(target.server));
  } catch (error) {
    return failed(target, started, String((error as Error).message ?? error));
  }
  for (const value of Object.values(secrets)) redact(value);
  const dir = join(config.workDir, "connector-tests", randomUUID());
  await mkdir(dir, { recursive: true });
  const name = `nakara-test-${randomUUID()}`;
  try {
    const spec = await dockerSpec(
      def,
      def.foreman.runner,
      { root: dir, internal: dir, repos: [] },
      target.hosts,
    ).catch((error: unknown) => {
      throw new Error(
        `the Foreman's sandbox could not start (${error instanceof Error ? error.message : String(error)})`,
      );
    });
    if (!spec)
      return failed(
        target,
        started,
        "A Connector is read only from the Foreman's sandbox, and the Foreman's runner has no dockerImage.",
      );
    const server = resolveMcp(
      { [target.name]: target.server } as never,
      secrets,
    )[target.name];
    const command = dockerize(
      {
        ...spec,
        name,
        mounts: [dir],
        readOnly: [...(spec.readOnly ?? []), ...MCP_CODE],
      },
      config.containerClaudeBin,
      dir,
      ["node", MCP_GATE, "--list-only"],
      {
        NAKARA_CONNECTOR: JSON.stringify({
          name: target.name,
          tools: target.tools,
          server,
        }),
        NODE_USE_ENV_PROXY: "1",
      },
    );
    let stdout: string;
    try {
      ({ stdout } = await exec(command.cmd, command.args, {
        env: command.env,
        timeout: TEST_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      }));
    } catch (error) {
      const e = error as {
        killed?: boolean;
        stderr?: string;
        message?: string;
      };
      if (e.killed)
        return failed(
          target,
          started,
          `It did not answer within ${TEST_TIMEOUT_MS / 1000} s.`,
        );
      return failed(
        target,
        started,
        (e.stderr?.trim() || e.message || String(error)).slice(-1000),
      );
    }
    const line = stdout.trim().split("\n").pop() ?? "";
    let list: GateList;
    try {
      list = JSON.parse(line) as GateList;
    } catch {
      return failed(target, started, "The gate gave no answer.");
    }
    const answer: ConnectorTest = {
      ...list,
      connector: target.name,
      at: new Date().toISOString(),
      test: true,
      ms: Date.now() - started,
    };
    if (list.error) {
      // A value the server echoed back stays out of what is stored and shown.
      let error = list.error;
      for (const value of Object.values(secrets))
        if (value) error = error.split(value).join("[secret]");
      answer.error = error;
      answer.explain = explainConnectorError(error, target);
    }
    return answer;
  } catch (error) {
    return failed(
      target,
      started,
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    // The container is removed by name: a timed-out docker CLI may leave it running.
    await exec("docker", ["rm", "-f", name], { timeout: 10_000 }).catch(
      () => undefined,
    );
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
