// The tools an answer used, as its chips read them (#188: a Connector is named).

/**
 * A tool's name as a chip reads it: `mcp__nakara__list_work_items` → `list
 * work items`; a Connector's tool names its Connector (#188):
 * `mcp__sentry__search_issues` → `sentry · search issues`.
 */
export function toolLabel(tool: string): string {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  const words = (s: string) => s.replace(/_/g, " ").toLowerCase();
  if (!server || !name) return words(tool);
  return server === "nakara" ? words(name) : `${server} · ${words(name)}`;
}

/** A Connector that could not be read in a turn (#188), from the answer's meta. */
export function connectorProblems(
  meta: unknown,
): { connector: string; error: string }[] {
  const connectors = (meta as { connectors?: unknown } | null)?.connectors;
  if (!Array.isArray(connectors)) return [];
  return connectors.flatMap((c) =>
    c &&
    typeof c === "object" &&
    typeof c.connector === "string" &&
    typeof c.error === "string"
      ? [{ connector: c.connector, error: c.error }]
      : [],
  );
}

/** The tools an answer used, from its meta, most used first. */
export function toolsOf(meta: unknown): { label: string; count: number }[] {
  const tools = (meta as { tools?: unknown } | null)?.tools;
  if (!tools || typeof tools !== "object") return [];
  return Object.entries(tools as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([tool, count]) => ({ label: toolLabel(tool), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
