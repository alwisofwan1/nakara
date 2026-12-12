import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type TestContext, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { ConversationSnapshot } from "./types.ts";

const SERVER = fileURLToPath(new URL("./conversationMcp.ts", import.meta.url));

const item = (
  id: number,
  stage: string,
): ConversationSnapshot["items"][number] => ({
  id,
  title: `Item ${id}`,
  stage,
  status: "active",
  repo: null,
  costUsd: 1,
  budgetUsd: 15,
  issueUrl: null,
  prUrl: null,
  createdAt: "t",
  updatedAt: "t",
  request: `Request ${id}`,
});

async function connect(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "state.json");
  const snapshot: ConversationSnapshot = {
    factory: { slug: "nakara", name: "Nakara" },
    dailyBudget: { capUsd: 20, spentUsd: 3.5 },
    items: [item(3, "implement"), item(2, "review"), item(1, "complete")],
    agents: [{ name: "implement", type: "IMPLEMENT", description: "Builds" }],
  };
  writeFileSync(state, JSON.stringify(snapshot));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { NAKARA_STATE: state },
    }),
  );
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { text: string }[];
    return { error: result.isError === true, text: content?.text ?? "" };
  };
  return { client, call };
}

test("the conversation server offers reads only", async (t) => {
  const { client } = await connect(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "factory_status",
    "get_work_item",
    "list_work_items",
  ]);
});

test("it answers from the turn's snapshot", async (t) => {
  const { call } = await connect(t);
  const status = JSON.parse((await call("factory_status")).text);
  assert.deepEqual(status.open, {
    total: 2,
    byStage: { implement: 1, review: 1 },
  });
  assert.deepEqual(status.dailyBudget, { capUsd: 20, spentUsd: 3.5 });
  const open = JSON.parse((await call("list_work_items", { open: true })).text);
  assert.deepEqual(
    open.map((i: { id: number }) => i.id),
    [3, 2],
  );
  assert.equal(open[0].request, undefined);
  const one = JSON.parse((await call("get_work_item", { id: 1 })).text);
  assert.equal(one.request, "Request 1");
  const missing = await call("get_work_item", { id: 99 });
  assert.ok(missing.error);
  assert.match(missing.text, /No Work Item #99/);
});
