// Tool calls through Connectors (#243, slice 2): counts for a Connector's
// usage, never a call's arguments or answer.
import { now, Repository } from "./repository.ts";

/** How long a call is kept. */
export const CALLS_KEPT_DAYS = 30;

export interface ConnectorUsage {
  /** Calls in the window. */
  calls: number;
  /** Of them, the ones that failed. */
  errors: number;
  byTool: { tool: string; calls: number; errors: number }[];
  /** Conversations that called it, newest first, at most three. */
  conversations: { id: number; at: string }[];
  /** How many Conversations called it in all. */
  conversationCount: number;
  /** Agent runs (not Conversation turns) that called it. */
  agentRuns: number;
}

export class ConnectorCallRepository extends Repository {
  /** One call; prunes rows older than CALLS_KEPT_DAYS. */
  recordCall(call: {
    factoryId: number;
    connector: string;
    tool: string;
    runId: number | null;
    conversationId: number | null;
    at?: string;
  }): void {
    const at = call.at ?? now();
    this.run(
      "INSERT INTO connector_calls (factory_id, connector, tool, run_id, conversation_id, ok, at) VALUES (?, ?, ?, ?, ?, 1, ?)",
      call.factoryId,
      call.connector,
      call.tool,
      call.runId,
      call.conversationId,
      at,
    );
    const cutoff = new Date(
      Date.parse(at) - CALLS_KEPT_DAYS * 86_400_000,
    ).toISOString();
    this.run("DELETE FROM connector_calls WHERE at < ?", cutoff);
  }

  /** Marks the run's latest call of `tool` through `connector` failed. */
  markFailed(runId: number, connector: string, tool: string): void {
    this.run(
      `UPDATE connector_calls SET ok = 0 WHERE id = (
         SELECT id FROM connector_calls
         WHERE run_id = ? AND connector = ? AND tool = ? AND ok = 1
         ORDER BY id DESC LIMIT 1)`,
      runId,
      connector,
      tool,
    );
  }

  /** A Connector's calls in a factory since `since`. */
  usage(factoryId: number, connector: string, since: string): ConnectorUsage {
    const byTool = this.all<{ tool: string; calls: number; errors: number }>(
      `SELECT tool, COUNT(*) AS calls, SUM(ok = 0) AS errors FROM connector_calls
       WHERE factory_id = ? AND connector = ? AND at >= ?
       GROUP BY tool ORDER BY calls DESC, tool`,
      factoryId,
      connector,
      since,
    ).map((r) => ({
      tool: r.tool,
      calls: Number(r.calls),
      errors: Number(r.errors),
    }));
    const conversations = this.all<{ id: number; at: string }>(
      `SELECT conversation_id AS id, MAX(at) AS at FROM connector_calls
       WHERE factory_id = ? AND connector = ? AND at >= ? AND conversation_id IS NOT NULL
       GROUP BY conversation_id ORDER BY at DESC`,
      factoryId,
      connector,
      since,
    );
    const agentRuns =
      this.get<{ n: number }>(
        `SELECT COUNT(DISTINCT run_id) AS n FROM connector_calls
         WHERE factory_id = ? AND connector = ? AND at >= ? AND conversation_id IS NULL AND run_id IS NOT NULL`,
        factoryId,
        connector,
        since,
      )?.n ?? 0;
    return {
      calls: byTool.reduce((n, t) => n + t.calls, 0),
      errors: byTool.reduce((n, t) => n + t.errors, 0),
      byTool,
      conversations: conversations.slice(0, 3),
      conversationCount: conversations.length,
      agentRuns: Number(agentRuns),
    };
  }
}
