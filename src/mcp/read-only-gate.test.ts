import assert from "node:assert/strict";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { type GateStatus, serveGate } from "./read-only-gate.ts";

/** A Connector that marks one tool read-only, one a write, and leaves one unmarked. */
async function upstream(calls: string[]) {
  const server = new McpServer({ name: "sentry", version: "1.0.0" });
  const tool = (name: string, readOnlyHint?: boolean) =>
    server.registerTool(
      name,
      {
        description: name,
        inputSchema: { q: z.string().optional() },
        ...(readOnlyHint !== undefined && { annotations: { readOnlyHint } }),
      },
      async ({ q }) => {
        calls.push(`${name}:${q ?? ""}`);
        return { content: [{ type: "text", text: `${name} ok` }] };
      },
    );
  tool("search_issues", true);
  tool("update_issue", false);
  tool("list_projects");
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "gate", version: "0" });
  await client.connect(clientSide);
  return client;
}

async function gated(
  tools: string[],
  connect: () => Promise<Client>,
): Promise<{ model: Client; statuses: GateStatus[] }> {
  const statuses: GateStatus[] = [];
  const [gateSide, modelSide] = InMemoryTransport.createLinkedPair();
  await serveGate({
    connector: "sentry",
    tools,
    connect,
    transport: gateSide,
    report: (s) => statuses.push(s),
  });
  const model = new Client({ name: "model", version: "0" });
  await model.connect(modelSide);
  return { model, statuses };
}

test("the gate offers only listed tools the server marks readOnlyHint: true, and forwards their calls (#188)", async () => {
  const calls: string[] = [];
  const { model, statuses } = await gated(
    ["search_issues", "update_issue", "list_projects", "gone"],
    () => upstream(calls),
  );
  const { tools } = await model.listTools();
  assert.deepEqual(
    tools.map((t) => t.name),
    ["search_issues"],
  );
  assert.deepEqual(statuses, [
    {
      connector: "sentry",
      offered: ["search_issues"],
      withheld: [
        { tool: "update_issue", why: "not read-only" },
        { tool: "list_projects", why: "not read-only" },
        { tool: "gone", why: "not served" },
      ],
    },
  ]);
  const ok = await model.callTool({
    name: "search_issues",
    arguments: { q: "crash" },
  });
  assert.equal(ok.isError, undefined);
  assert.deepEqual(calls, ["search_issues:crash"]);
});

test("a write tool, even one the server serves, is refused at the gate and never reaches the server (#188)", async () => {
  const calls: string[] = [];
  const { model } = await gated(["search_issues", "update_issue"], () =>
    upstream(calls),
  );
  const refused = await model.callTool({
    name: "update_issue",
    arguments: { q: "close" },
  });
  assert.equal(refused.isError, true);
  assert.deepEqual(calls, []);
});

test("a Connector that cannot start offers nothing and says why (#188)", async () => {
  const { model, statuses } = await gated(["search_issues"], async () => {
    throw new Error("401 Unauthorized");
  });
  assert.deepEqual((await model.listTools()).tools, []);
  assert.equal(statuses[0]?.error, "401 Unauthorized");
  assert.deepEqual(statuses[0]?.offered, []);
});

test("the gate's stdio entry serves a command Connector's read-only tools with its env, and leaves its status (#188)", async (t) => {
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { StdioClientTransport } = await import(
    "@modelcontextprotocol/sdk/client/stdio.js"
  );
  const dir = await mkdtemp(join(tmpdir(), "nakara-gate-"));
  const statusPath = join(dir, "connector-fixture.json");
  const model = new Client({ name: "model", version: "0" });
  await model.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("./readOnlyGate.ts", import.meta.url).pathname],
      env: {
        PATH: process.env.PATH ?? "",
        NAKARA_CONNECTOR: JSON.stringify({
          name: "fixture",
          tools: ["search_issues", "update_issue", "list_projects"],
          server: {
            command: process.execPath,
            args: [
              new URL("./test-fixtures/annotated-server.ts", import.meta.url)
                .pathname,
            ],
            env: { SECRET: "s3cr3t" },
          },
        }),
        NAKARA_CONNECTOR_STATUS: statusPath,
      },
    }),
  );
  t.after(() => model.close());
  const { tools } = await model.listTools();
  assert.deepEqual(
    tools.map((x) => x.name),
    ["search_issues"],
  );
  const found = await model.callTool({ name: "search_issues", arguments: {} });
  assert.deepEqual(found.content, [
    { type: "text", text: "found with s3cr3t" },
  ]);
  assert.equal(
    (await model.callTool({ name: "update_issue", arguments: {} })).isError,
    true,
  );
  const status = JSON.parse(await readFile(statusPath, "utf8")) as GateStatus;
  assert.deepEqual(status.offered, ["search_issues"]);
});
