// Stdio MCP server that Claude Code spawns for one Conversation Turn (ADR
// 0007). It is read-only by reach: it answers from the turn's snapshot and
// has no tool that records an action, so no write can be made through it.
import { readFileSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import type { ConversationSnapshot } from "./types.ts";

const statePath = process.env.NAKARA_STATE;
if (!statePath) throw new Error("NAKARA_STATE is required");
const snapshot = JSON.parse(
  readFileSync(statePath, "utf8"),
) as ConversationSnapshot;

const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const server = new McpServer({ name: "nakara", version: "0.1.0" });

server.registerTool(
  "factory_status",
  {
    description:
      "The factory's name, today's spend against its Daily Budget (UTC day), how many Work Items are open by stage, and its agents.",
    inputSchema: {},
  },
  async () => {
    const open = snapshot.items.filter(
      (i) => i.stage !== "complete" && i.stage !== "cancelled",
    );
    const byStage: Record<string, number> = {};
    for (const i of open) byStage[i.stage] = (byStage[i.stage] ?? 0) + 1;
    return json({
      factory: snapshot.factory,
      dailyBudget: snapshot.dailyBudget,
      open: { total: open.length, byStage },
      agents: snapshot.agents,
    });
  },
);

server.registerTool(
  "list_work_items",
  {
    description:
      "The factory's Work Items, newest activity first: open ones and the latest closed ones. Filter by stage, or open only.",
    inputSchema: {
      open: z.boolean().optional(),
      stage: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
  },
  async ({ open, stage, limit }) =>
    json(
      snapshot.items
        .filter(
          (i) =>
            (!open || (i.stage !== "complete" && i.stage !== "cancelled")) &&
            (!stage || i.stage === stage),
        )
        .slice(0, limit ?? 50)
        .map(({ request: _request, ...summary }) => summary),
    ),
);

server.registerTool(
  "get_work_item",
  {
    description:
      "One Work Item of the factory by its id, with the start of its request.",
    inputSchema: { id: z.number().int() },
  },
  async ({ id }) => {
    const item = snapshot.items.find((i) => i.id === id);
    return item
      ? json(item)
      : {
          content: [
            {
              type: "text" as const,
              text: `No Work Item #${id} among the factory's open and latest closed ones.`,
            },
          ],
          isError: true,
        };
  },
);

await server.connect(new StdioServerTransport());
