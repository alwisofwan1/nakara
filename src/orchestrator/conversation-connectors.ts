// A Conversation turn's Connectors (#188): each is served to the harness
// through the read-only gate inside the turn's sandbox, with its own
// secrets; one that cannot be prepared is left out and said why.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { connectorsOf } from "../definition/connectors.ts";
import { type Definition, SECRET_REF } from "../definition/load.ts";
import { sandboxOf } from "../definition/reach.ts";
import type { GateStatus } from "../mcp/read-only-gate.ts";
import type { Store } from "../db.ts";
import { pickSecrets } from "../secrets.ts";
import { resolveMcp } from "./run-support.ts";

export const MCP_GATE = fileURLToPath(
  new URL("../mcp/readOnlyGate.ts", import.meta.url),
);

/** The secret names a server's strings refer to. */
function secretNames(server: unknown): string[] {
  return [
    ...new Set(
      [...JSON.stringify(server).matchAll(SECRET_REF)].map((m) => m[1] ?? ""),
    ),
  ].filter(Boolean);
}

const statusFile = (turnDir: string, name: string) =>
  join(turnDir, `connector-${name}.json`);

export interface TurnConnectors {
  /** The gates, by Connector name, for the harness's MCP config. */
  mcp: Record<string, unknown>;
  /** `mcp__<connector>__<tool>` for each listed tool; the gate offers the read-only ones. */
  allowed: string[];
  /** The hosts the turn's sandbox may reach for them. */
  hosts: string[];
  /** Secret values, to redact from logs. */
  secrets: string[];
  /** Connectors left out before the turn, and why. */
  failed: GateStatus[];
}

/** Prepare the factory's Connectors for a turn; none without the Foreman's sandbox. */
export async function turnConnectors(
  def: Definition,
  secretsPath: string,
  turnDir: string,
  /** Refreshes a Connector's OAuth sign-in when due, on the host (#243). */
  refresh: (name: string) => Promise<void> = async () => {},
): Promise<TurnConnectors> {
  const out: TurnConnectors = {
    mcp: {},
    allowed: [],
    hosts: [],
    secrets: [],
    failed: [],
  };
  // A Connector's content is untrusted: it is read only from a sandbox (ADR 0003).
  if (!sandboxOf(def.runners, def.foreman.runner)) return out;
  for (const c of connectorsOf(def)) {
    // The harness's own server keeps its name.
    if (c.name === "nakara") continue;
    let secrets: Record<string, string>;
    try {
      await refresh(c.name);
      secrets = await pickSecrets(secretsPath, secretNames(c.server));
    } catch (error) {
      out.failed.push({
        connector: c.name,
        offered: [],
        withheld: [],
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    out.secrets.push(...Object.values(secrets));
    out.mcp[c.name] = {
      command: "node",
      args: [MCP_GATE],
      env: {
        NAKARA_CONNECTOR: JSON.stringify({
          name: c.name,
          tools: c.tools,
          server: resolveMcp({ [c.name]: c.server }, secrets)[c.name],
        }),
        NAKARA_CONNECTOR_STATUS: statusFile(turnDir, c.name),
        // Node's fetch goes through the sandbox's egress proxy.
        NODE_USE_ENV_PROXY: "1",
      },
    };
    out.allowed.push(...c.tools.map((t) => `mcp__${c.name}__${t}`));
    out.hosts.push(...c.hosts);
  }
  out.hosts = [...new Set(out.hosts)];
  return out;
}

/** The kv key of a Connector's last read in a factory, for its tab (#188). */
export const connectorReadKey = (factoryId: number, name: string) =>
  `connector:${factoryId}:${name}:last`;

/** Where a Connector came from when Nakara checked nothing of it: the MCP Registry or a pasted config (#243). Cleared by its first good read. */
export const connectorOriginKey = (factoryId: number, name: string) =>
  `connector-origin:${factoryId}:${name}`;

/** A Connector's last read: when, and what the gate offered or why it could not. */
export type ConnectorRead = GateStatus & {
  at: string;
  /** Set when a Test (#243) made this read, not a Conversation turn. */
  test?: true;
  ms?: number;
  /** A Test's list of every tool served, read-only or not. */
  served?: { tool: string; readOnly: boolean }[];
  /** A failed Test's reason in the Operator's words. */
  explain?: string;
  /** When the reads began failing, while they still do. */
  failingSince?: string;
};

/** What each Connector offered in the turn, or why it could not; empty without Connectors. */
export async function connectorStatuses(
  prepared: TurnConnectors,
  turnDir: string,
): Promise<GateStatus[]> {
  const read = await Promise.all(
    Object.keys(prepared.mcp).map(async (name) => {
      try {
        return JSON.parse(
          await readFile(statusFile(turnDir, name), "utf8"),
        ) as GateStatus;
      } catch {
        // The harness never listed its tools, or the gate did not start.
        return {
          connector: name,
          offered: [],
          withheld: [],
          error: "it did not start in the sandbox",
        } satisfies GateStatus;
      }
    }),
  );
  return [...prepared.failed, ...read];
}

/**
 * Counts tool calls through a factory's Connectors (#243): `onUse` and
 * `onError` take the harness's tool names (`mcp__<connector>__<tool>`) and
 * record those of a Connector; any other tool is ignored.
 */
export function connectorCallRecorder(
  store: Store,
  run: { id: number; factoryId: number; conversationId: number | null },
  connectors: readonly string[],
) {
  const split = (name: string) => {
    for (const connector of connectors) {
      const prefix = `mcp__${connector}__`;
      if (name.startsWith(prefix))
        return { connector, tool: name.slice(prefix.length) };
    }
    return null;
  };
  return {
    onUse(name: string) {
      const call = split(name);
      if (call)
        store.repos.connectorCalls.recordCall({
          factoryId: run.factoryId,
          connector: call.connector,
          tool: call.tool,
          runId: run.id,
          conversationId: run.conversationId,
        });
    },
    onError(name: string) {
      const call = split(name);
      if (call)
        store.repos.connectorCalls.markFailed(
          run.id,
          call.connector,
          call.tool,
        );
    },
  };
}

/**
 * Keeps a read as the Connector's last one (#243). A failure after a failure
 * keeps when the failing began, for "failing since".
 */
export function keepConnectorRead(
  store: Store,
  factoryId: number,
  read: ConnectorRead,
): void {
  const key = connectorReadKey(factoryId, read.connector);
  let since: string | undefined;
  if (read.error) {
    const previous = store.getKv(key);
    const last = previous ? (JSON.parse(previous) as ConnectorRead) : null;
    since = last?.error ? (last.failingSince ?? last.at) : read.at;
  }
  store.repos.kv.setKv(
    key,
    JSON.stringify({ ...read, ...(since && { failingSince: since }) }),
  );
  // A read that served tools verifies a Connector from the Registry or a paste.
  if (!read.error)
    store.repos.kv.deleteKv(connectorOriginKey(factoryId, read.connector));
}
