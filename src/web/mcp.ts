// /mcp (#242): Nakara as an MCP server for the Operator's own clients, over
// Streamable HTTP, stateless, with JSON responses. The token middleware in
// server.ts has already proved the Operator (an Access Token, the Operator
// token or a Cloudflare Access JWT) and set what the request may reach.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";

import type { AccessToken } from "../db/access-tokens.ts";
import {
  type OperatorAccess,
  type OperatorOptions,
  type OperatorRegistry,
  operatorServer,
} from "../mcp/operator-tools.ts";
import type { Metrics } from "../telemetry/metrics.ts";

/** Who is calling /mcp: an Access Token, or the Operator's own proof (no token). */
export interface McpCaller {
  access: OperatorAccess;
  token: AccessToken | null;
}

export type McpEnv = { Variables: { mcpCaller: McpCaller } };

/** Tool calls per caller per minute (Q5). */
export const MCP_CALLS_PER_MINUTE = 120;
/** ask_foreman calls per caller per minute (Q5): each may start a paid turn. */
export const ASKS_PER_MINUTE = 2;
const MINUTE = 60_000;

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: unknown; clientInfo?: { name?: unknown } };
}

const messagesOf = (body: unknown): RpcMessage[] =>
  (Array.isArray(body) ? body : [body]).filter(
    (m): m is RpcMessage => typeof m === "object" && m !== null,
  );

const rpcError = (id: RpcMessage["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

/** A caller's tool calls in the last minute: a sliding window in memory. */
export class CallLimiter {
  private readonly calls = new Map<string, number[]>();
  private readonly perMinute: number;
  private readonly clock: () => number;
  constructor(perMinute: number, clock: () => number = Date.now) {
    this.perMinute = perMinute;
    this.clock = clock;
  }
  /** Seconds until `count` more calls fit; 0 when they fit now (and are counted). */
  take(key: string, count: number): number {
    const at = this.clock();
    const recent = (this.calls.get(key) ?? []).filter((t) => at - t < MINUTE);
    if (recent.length + count > this.perMinute) {
      this.calls.set(key, recent);
      const oldest = recent[recent.length + count - this.perMinute - 1] ?? at;
      return Math.max(1, Math.ceil((oldest + MINUTE - at) / 1000));
    }
    for (let i = 0; i < count; i++) recent.push(at);
    this.calls.set(key, recent);
    return 0;
  }
}

export function mcpRoutes(
  registry: OperatorRegistry,
  metrics: Metrics,
  limiter = new CallLimiter(MCP_CALLS_PER_MINUTE),
  asks = new CallLimiter(ASKS_PER_MINUTE),
  options: Pick<OperatorOptions, "fetchIssue" | "pollMs"> = {},
) {
  const { store } = registry;
  return new Hono<McpEnv>().all("/", async (c) => {
    // Stateless: no server-sent stream to open (GET) and no session to end (DELETE).
    if (c.req.method !== "POST")
      return c.json(
        rpcError(null, -32000, "Method not allowed: POST JSON-RPC to /mcp"),
        405,
        { Allow: "POST" },
      );
    const caller = c.get("mcpCaller");
    const body: unknown = await c.req.raw
      .clone()
      .json()
      .catch(() => undefined);
    const messages = messagesOf(body);
    const calls = messages.filter((m) => m.method === "tools/call");
    const key = caller.token ? `token:${caller.token.id}` : "operator";
    if (calls.length) {
      const wait = limiter.take(key, calls.length);
      if (wait) {
        for (const call of calls)
          metrics.mcpCalls.inc({
            tool: String(call.params?.name ?? ""),
            outcome: "limited",
          });
        return c.json(
          rpcError(
            calls[0]?.id,
            -32000,
            `Too many calls: at most ${MCP_CALLS_PER_MINUTE} a minute. Retry in ${wait} s.`,
          ),
          429,
          { "Retry-After": String(wait) },
        );
      }
    }
    if (caller.token) {
      const client = messages.find((m) => m.method === "initialize")?.params
        ?.clientInfo?.name;
      store.repos.accessTokens.touchToken(
        caller.token.id,
        typeof client === "string" ? client.slice(0, 100) : null,
      );
    }

    const server = operatorServer(registry, caller.access, {
      ...options,
      via: caller.token?.name ?? "MCP",
      askWait: () => asks.take(key, 1),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      const response = await transport.handleRequest(c.req.raw, {
        parsedBody: body,
      });
      if (calls.length) {
        const answers = messagesOf(
          await response
            .clone()
            .json()
            .catch(() => undefined),
        ) as (RpcMessage & {
          result?: { isError?: boolean };
          error?: unknown;
        })[];
        for (const call of calls) {
          const answer = answers.find((a) => a.id === call.id);
          metrics.mcpCalls.inc({
            tool: String(call.params?.name ?? ""),
            outcome:
              !answer || answer.error || answer.result?.isError
                ? "error"
                : "ok",
          });
        }
      }
      return response;
    } finally {
      await transport.close();
      await server.close();
    }
  });
}
