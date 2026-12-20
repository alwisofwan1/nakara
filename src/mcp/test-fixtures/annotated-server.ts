// A stdio MCP server for the gate's tests (#188): one read-only tool, one
// write, one unmarked. It echoes SECRET so a test sees its env arrived.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "annotated", version: "1.0.0" });
const reply = (text: string) => async () => ({
  content: [{ type: "text" as const, text }],
});
server.registerTool(
  "search_issues",
  { description: "search", annotations: { readOnlyHint: true } },
  reply(`found with ${process.env.SECRET ?? "no secret"}`),
);
server.registerTool(
  "update_issue",
  { description: "update", annotations: { readOnlyHint: false } },
  reply("updated"),
);
server.registerTool("list_projects", { description: "list" }, reply("listed"));
await server.connect(new StdioServerTransport());
