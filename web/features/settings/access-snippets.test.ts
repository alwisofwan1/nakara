import { describe, expect, it } from "vitest";
import { expiresAt, mcpSnippet } from "./access-snippets";

const url = "https://nakara.example.com/mcp";

describe("mcpSnippet", () => {
  it("gives Claude Code its mcp add command", () => {
    expect(mcpSnippet("claude-code", url, "nk_abc")).toBe(
      'claude mcp add --transport http nakara https://nakara.example.com/mcp --header "Authorization: Bearer nk_abc"',
    );
  });
  it("gives Cursor and Claude Desktop mcpServers JSON", () => {
    expect(JSON.parse(mcpSnippet("json", url, "nk_abc"))).toEqual({
      mcpServers: {
        nakara: {
          type: "http",
          url,
          headers: { Authorization: "Bearer nk_abc" },
        },
      },
    });
  });
  it("gives Codex a config.toml block", () => {
    expect(mcpSnippet("codex", url, "nk_abc")).toBe(
      '[mcp_servers.nakara]\nurl = "https://nakara.example.com/mcp"\nhttp_headers = { "Authorization" = "Bearer nk_abc" }',
    );
  });
});

describe("expiresAt", () => {
  it("adds days, or leaves Never out", () => {
    expect(expiresAt(30, Date.UTC(2026, 0, 1))).toBe(
      "2026-01-31T00:00:00.000Z",
    );
    expect(expiresAt(null)).toBeUndefined();
  });
});
