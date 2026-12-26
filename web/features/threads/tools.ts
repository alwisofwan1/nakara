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

const NOUNS: Record<string, string> = {
  mcp__nakara__factory_status: "Factory status",
  mcp__nakara__needs_attention: "Needs you",
  mcp__nakara__list_work_items: "Work Items",
  mcp__nakara__get_work_item: "Work Item detail",
  mcp__nakara__list_pull_requests: "Pull requests",
  mcp__nakara__github_status: "GitHub status",
  mcp__nakara__search_conversations: "Past Conversations",
  mcp__nakara__get_conversation: "Conversation detail",
  mcp__nakara__offer_work_item: "Work Item offer",
  mcp__nakara__offer_actions: "Action offer",
  Read: "Files",
  Grep: "Code search",
  Glob: "File names",
  Bash: "Commands",
};

/**
 * A tool as a thing, for the phone's status card and tools line (#43): what
 * it looks at, not that it is looking now. Any other tool keeps its label.
 */
export const toolNoun = (tool: string): string =>
  (Object.hasOwn(NOUNS, tool) ? NOUNS[tool] : undefined) ?? toolLabel(tool);

/** The tools of a stored answer on one line: "Files ×3, Work Items". */
export const toolsLine = (
  tools: readonly { tool: string; count: number }[],
): string =>
  tools
    .map(
      ({ tool, count }) => `${toolNoun(tool)}${count > 1 ? ` ×${count}` : ""}`,
    )
    .join(", ");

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
export function toolsOf(
  meta: unknown,
): { tool: string; label: string; count: number }[] {
  const tools = (meta as { tools?: unknown } | null)?.tools;
  if (!tools || typeof tools !== "object") return [];
  return Object.entries(tools as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([tool, count]) => ({ tool, label: toolLabel(tool), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
