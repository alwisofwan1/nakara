// The read-only gate (#188, ADR 0007): between a Conversation turn and one
// Connector. It lists the Connector's tools and offers back only those the
// server itself annotates `readOnlyHint: true` and the Operator listed;
// every call is forwarded unchanged, and any other name is refused.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

/** What the gate found, for the turn's answer and the factory's log. */
export interface GateStatus {
  connector: string;
  /** The tools offered to the turn. */
  offered: string[];
  /** Listed by the Operator but not offered: not read-only by the server's word, or not served. */
  withheld: { tool: string; why: "not read-only" | "not served" }[];
  /** Why the Connector could not be read; absent when it could. */
  error?: string;
}

/** Every tool a Connector serves, through each page of tools/list. */
export async function servedTools(client: Client): Promise<Tool[]> {
  const served: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    served.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return served;
}

/** A Test's answer (#243): what a Connector serves, beside what the gate would offer. */
export interface GateList extends GateStatus {
  /** Every tool it serves, and whether its server marks it read-only. */
  served: { tool: string; readOnly: boolean }[];
}

/** The tools to offer: those listed by the Operator that the server marks read-only. */
export function readOnlyTools(
  served: Tool[],
  listed: readonly string[],
): { offered: Tool[]; withheld: GateStatus["withheld"] } {
  const byName = new Map(served.map((t) => [t.name, t]));
  const offered: Tool[] = [];
  const withheld: GateStatus["withheld"] = [];
  for (const name of listed) {
    const tool = byName.get(name);
    if (!tool) withheld.push({ tool: name, why: "not served" });
    // Only the server's own `true` counts: absent or false is not read-only.
    else if (tool.annotations?.readOnlyHint === true) offered.push(tool);
    else withheld.push({ tool: name, why: "not read-only" });
  }
  return { offered, withheld };
}

/**
 * Serve the gate on `transport` for `connector`, whose upstream client
 * `connect` opens. `report` receives the status once the tools are known
 * (or the Connector failed).
 */
export async function serveGate({
  connector,
  tools,
  connect,
  transport,
  report,
}: {
  connector: string;
  tools: readonly string[];
  connect: () => Promise<Client>;
  transport: Transport;
  report: (status: GateStatus) => void;
}): Promise<Server> {
  // Opened once, on the first list: the harness waits for the gate's own
  // start only, and a slow Connector delays only its own tools.
  let opened:
    | Promise<{ client: Client; offered: Map<string, Tool> } | null>
    | undefined;
  const open = () =>
    (opened ??= (async () => {
      try {
        const client = await connect();
        const served = await servedTools(client);
        const { offered, withheld } = readOnlyTools(served, tools);
        report({
          connector,
          offered: offered.map((t) => t.name),
          withheld,
        });
        return { client, offered: new Map(offered.map((t) => [t.name, t])) };
      } catch (error) {
        report({
          connector,
          offered: [],
          withheld: [],
          error: (error instanceof Error ? error.message : String(error)).slice(
            0,
            500,
          ),
        });
        return null;
      }
    })());

  const server = new Server(
    { name: `nakara-gate-${connector}`, version: "0.1.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const upstream = await open();
    return { tools: upstream ? [...upstream.offered.values()] : [] };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const upstream = await open();
    const name = request.params.name;
    if (!upstream?.offered.has(name))
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: `${connector} · ${name} is not a read-only tool of this Connector; a Conversation cannot call it.`,
          },
        ],
      };
    return upstream.client.callTool({
      name,
      arguments: request.params.arguments ?? {},
    });
  });
  await server.connect(transport);
  return server;
}
