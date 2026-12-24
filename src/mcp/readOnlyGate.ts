// Stdio entry of the read-only gate (#188), which a Conversation turn's
// harness spawns once per Connector inside the turn's sandbox. The
// Connector, its secrets substituted, comes in NAKARA_CONNECTOR; the gate
// leaves what it offered in NAKARA_CONNECTOR_STATUS for the runner.
// With --list-only (a Test, #243) it serves nothing: it lists the tools,
// prints a GateList on stdout and exits.
import { writeFileSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import {
  type GateList,
  readOnlyTools,
  serveGate,
  servedTools,
} from "./read-only-gate.ts";

interface ConnectorSpec {
  name: string;
  tools: string[];
  server:
    | { command: string; args: string[]; env: Record<string, string> }
    | { url: string; headers: Record<string, string> };
}

const raw = process.env.NAKARA_CONNECTOR;
if (!raw) throw new Error("NAKARA_CONNECTOR is required");
const spec = JSON.parse(raw) as ConnectorSpec;
const statusPath = process.env.NAKARA_CONNECTOR_STATUS;

/** The sandbox's egress proxy, which a command Connector's own calls go through. */
const PROXY_ENV = [
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
];

const connect = async () => {
  const client = new Client({ name: "nakara-gate", version: "0.1.0" });
  const s = spec.server;
  await client.connect(
    "command" in s
      ? new StdioClientTransport({
          command: s.command,
          args: s.args,
          env: {
            ...getDefaultEnvironment(),
            ...Object.fromEntries(
              PROXY_ENV.flatMap((k) =>
                process.env[k] ? [[k, process.env[k]]] : [],
              ),
            ),
            ...s.env,
          },
          stderr: "ignore",
        })
      : new StreamableHTTPClientTransport(new URL(s.url), {
          requestInit: { headers: s.headers },
        }),
  );
  return client;
};

/** An error with its causes: fetch hides the proxy's or server's answer in `cause`. */
function causes(error: unknown): string {
  const parts: string[] = [];
  for (let e = error, i = 0; e && i < 4; i++) {
    const text =
      e instanceof Error
        ? e.message || (e as NodeJS.ErrnoException).code || e.name
        : String(e);
    if (text && !parts.includes(text)) parts.push(text);
    e = e instanceof Error ? e.cause : undefined;
  }
  return parts.join(": ");
}

if (process.argv.includes("--list-only")) {
  let out: GateList;
  try {
    const client = await connect();
    const served = await servedTools(client);
    const { offered, withheld } = readOnlyTools(served, spec.tools);
    out = {
      connector: spec.name,
      offered: offered.map((t) => t.name),
      withheld,
      served: served.map((t) => ({
        tool: t.name,
        readOnly: t.annotations?.readOnlyHint === true,
      })),
    };
    await client.close().catch(() => undefined);
  } catch (error) {
    out = {
      connector: spec.name,
      offered: [],
      withheld: [],
      served: [],
      error: causes(error).slice(0, 1000),
    };
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exit(0);
}

await serveGate({
  connector: spec.name,
  tools: spec.tools,
  transport: new StdioServerTransport(),
  report: (status) => {
    if (statusPath) writeFileSync(statusPath, JSON.stringify(status));
  },
  connect,
});
