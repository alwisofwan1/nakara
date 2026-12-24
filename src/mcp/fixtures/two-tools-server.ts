// A stdio MCP server for tests: one read-only tool and one that is not.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "fixture", version: "0.0.0" });
server.registerTool(
  "search_issues",
  { description: "Search", annotations: { readOnlyHint: true } },
  async () => ({ content: [{ type: "text", text: "[]" }] }),
);
server.registerTool("update_issue", { description: "Update" }, async () => ({
  content: [{ type: "text", text: "ok" }],
}));
await server.connect(new StdioServerTransport());
