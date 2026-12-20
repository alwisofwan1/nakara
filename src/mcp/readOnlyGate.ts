// Stdio entry of the read-only gate (#188), which a Conversation turn's
// harness spawns once per Connector inside the turn's sandbox. The
// Connector, its secrets substituted, comes in NAKARA_CONNECTOR; the gate
// leaves what it offered in NAKARA_CONNECTOR_STATUS for the runner.
import { writeFileSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { serveGate } from "./read-only-gate.ts";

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

await serveGate({
  connector: spec.name,
  tools: spec.tools,
  transport: new StdioServerTransport(),
  report: (status) => {
    if (statusPath) writeFileSync(statusPath, JSON.stringify(status));
  },
  connect: async () => {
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
  },
});
