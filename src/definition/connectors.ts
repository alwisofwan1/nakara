// Connectors (#188): factory MCP servers a Conversation reads through. Only
// a factory-level server marked `conversation: true` is one; its tools are
// offered to a Conversation turn only when the server annotates them
// `readOnlyHint: true` (the gate, src/mcp/readOnlyGate.ts).
import type { Definition } from "./load.ts";
import type { McpServer } from "./schema.ts";

type Served = Exclude<McpServer, { warpId: string }>;

export interface Connector {
  name: string;
  server: Served;
  /** The tools the Operator listed; the gate offers those the server marks read-only. */
  tools: string[];
  /** The hosts the Connector reaches: its URL's host and its `egress`. */
  hosts: string[];
}

/** The hosts a server reaches: a url server's host, plus its `egress` list. */
export function serverHosts(server: Served): string[] {
  const host = "url" in server ? URL.parse(server.url)?.hostname : undefined;
  return [...new Set([...(host ? [host] : []), ...(server.egress ?? [])])];
}

/** The factory's Connectors, in declaration order. */
export function connectorsOf(def: Pick<Definition, "factory">): Connector[] {
  return Object.entries(def.factory.mcpServers ?? {}).flatMap(
    ([name, server]) =>
      "warpId" in server || !server.conversation
        ? []
        : [
            {
              name,
              server,
              tools: server.tools ?? [],
              hosts: serverHosts(server),
            },
          ],
  );
}

/** Whether agents get a factory server: all do unless it says `agents: false`. */
export const forAgents = (server: McpServer) =>
  "warpId" in server || server.agents !== false;
