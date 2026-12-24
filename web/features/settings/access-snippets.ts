// The setup snippet each MCP client takes for Nakara's /mcp (#242, slice 3).

export type McpClient = "claude-code" | "json" | "codex";

export const MCP_CLIENTS: { id: McpClient; label: string; hint: string }[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    hint: "Run it in a terminal.",
  },
  {
    id: "json",
    label: "Cursor · Claude Desktop",
    hint: "Add it to mcpServers in the client's MCP config file.",
  },
  {
    id: "codex",
    label: "Codex",
    hint: "Add it to ~/.codex/config.toml.",
  },
];

/** The snippet that points `client` at `url` with `token`. */
export function mcpSnippet(client: McpClient, url: string, token: string) {
  const bearer = `Bearer ${token}`;
  if (client === "claude-code")
    return `claude mcp add --transport http nakara ${url} --header "Authorization: ${bearer}"`;
  if (client === "json")
    return JSON.stringify(
      {
        mcpServers: {
          nakara: { type: "http", url, headers: { Authorization: bearer } },
        },
      },
      null,
      2,
    );
  return [
    "[mcp_servers.nakara]",
    `url = "${url}"`,
    `http_headers = { "Authorization" = "${bearer}" }`,
  ].join("\n");
}

/** The expiry choices of New token, in days; null never expires. */
export const EXPIRY_DAYS = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
  { days: null, label: "Never" },
] as const;

export const expiresAt = (days: number | null, now = Date.now()) =>
  days === null ? undefined : new Date(now + days * 86_400_000).toISOString();
