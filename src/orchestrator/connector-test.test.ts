import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { MCP_GATE } from "./conversation-connectors.ts";
import { explainConnectorError } from "./connector-test.ts";

const exec = promisify(execFile);
const FIXTURE = fileURLToPath(
  new URL("../mcp/fixtures/two-tools-server.ts", import.meta.url),
);

const listOnly = async (server: unknown, tools: string[]) => {
  const { stdout } = await exec(process.execPath, [MCP_GATE, "--list-only"], {
    env: {
      ...process.env,
      NAKARA_CONNECTOR: JSON.stringify({ name: "sentry", tools, server }),
    },
    timeout: 30_000,
  });
  return JSON.parse(stdout.trim());
};

test("the gate's --list-only lists every tool, marks read-only ones and what it would offer", async () => {
  const list = await listOnly(
    { command: process.execPath, args: [FIXTURE], env: {} },
    ["search_issues", "update_issue", "gone"],
  );
  assert.deepEqual(list, {
    connector: "sentry",
    offered: ["search_issues"],
    withheld: [
      { tool: "update_issue", why: "not read-only" },
      { tool: "gone", why: "not served" },
    ],
    served: [
      { tool: "search_issues", readOnly: true },
      { tool: "update_issue", readOnly: false },
    ],
  });
});

test("a command that is not there fails the list, naming it", async () => {
  const list = await listOnly(
    { command: "npx-not-here", args: [], env: {} },
    [],
  );
  assert.match(list.error, /spawn npx-not-here ENOENT/);
  assert.equal(
    explainConnectorError(list.error, {
      server: { command: "npx-not-here" },
      hosts: [],
    }),
    "The command npx-not-here is not in the runner image.",
  );
});

test("a failed Test is said in the Operator's words", () => {
  const url = {
    server: { url: "https://mcp.sentry.dev/mcp" },
    hosts: ["mcp.sentry.dev"],
  };
  assert.equal(
    explainConnectorError("secret SENTRY_TOKEN not in /data/secrets.env", url),
    "The secret SENTRY_TOKEN is missing: paste its value and save it.",
  );
  assert.equal(
    explainConnectorError(
      "Error POSTing to endpoint (HTTP 401): Unauthorized",
      url,
    ),
    "The server answered 401 from mcp.sentry.dev: check the token.",
  );
  assert.equal(
    explainConnectorError(
      "fetch failed: api.linear.app:443 is not on the egress allowlist",
      { server: { command: "npx" }, hosts: ["mcp.linear.app"] },
    ),
    "A host it calls is not allowed: add it to the Connector's hosts (allowed: mcp.linear.app).",
  );
  assert.equal(
    explainConnectorError(
      "the Foreman's sandbox could not start (Docker 25 is too old)",
      url,
    ),
    "The Foreman's sandbox could not start: Docker 25 is too old",
  );
  assert.equal(explainConnectorError("something odd", url), undefined);
});
