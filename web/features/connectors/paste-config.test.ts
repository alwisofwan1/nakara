import { describe, expect, it } from "vitest";

import { looksSecret, parseMcpConfig } from "./paste-config";

describe("parseMcpConfig (#243, slice 4)", () => {
  it("takes a Claude Desktop config's literal key out into a secret", () => {
    const servers = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          linear: {
            command: "npx",
            args: ["-y", "linear-mcp@1.0.0"],
            env: { LINEAR_API_KEY: "lin_api_abc123", LOG_LEVEL: "warn" },
          },
        },
      }),
    );
    expect(servers).toEqual([
      {
        name: "linear",
        server: {
          command: "npx",
          args: ["-y", "linear-mcp@1.0.0"],
          env: { LINEAR_API_KEY: "{{LINEAR_API_KEY}}", LOG_LEVEL: "warn" },
        },
        secrets: { LINEAR_API_KEY: "lin_api_abc123" },
      },
    ]);
    // What a save sends holds only the reference.
    expect(JSON.stringify(servers[0]?.server)).not.toContain("lin_api_abc123");
  });

  it("splits a Bearer header and keeps plain values; VS Code and Windsurf shapes", () => {
    const [remote] = parseMcpConfig(
      JSON.stringify({
        servers: {
          "My Tracker": {
            type: "http",
            url: "https://tracker.example.com/mcp",
            headers: {
              Authorization: "Bearer sk_live_9f8e7d",
              "X-Org": "acme",
            },
          },
        },
      }),
    );
    expect(remote).toEqual({
      name: "my-tracker",
      server: {
        url: "https://tracker.example.com/mcp",
        headers: {
          Authorization: "Bearer {{MY_TRACKER_TOKEN}}",
          "X-Org": "acme",
        },
      },
      secrets: { MY_TRACKER_TOKEN: "sk_live_9f8e7d" },
    });
    const [windsurf] = parseMcpConfig(
      JSON.stringify({
        mcpServers: { ctx: { serverUrl: "https://ctx.dev/mcp" } },
      }),
    );
    expect(windsurf?.server).toEqual({
      url: "https://ctx.dev/mcp",
      headers: {},
    });
  });

  it("keeps existing {{NAME}} references, and names clashing secrets apart", () => {
    const servers = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          a: { command: "a", env: { API_KEY: "one-1", TOKEN: "{{KEPT}}" } },
          b: { command: "b", env: { API_KEY: "two-2" } },
        },
      }),
    );
    expect(servers[0]?.server).toMatchObject({
      env: { API_KEY: "{{API_KEY}}", TOKEN: "{{KEPT}}" },
    });
    expect(servers[1]?.secrets).toEqual({ API_KEY_2: "two-2" });
  });

  it("says why when nothing parses", () => {
    expect(() => parseMcpConfig("{ nope")).toThrow(/not JSON/);
    expect(() => parseMcpConfig('{"mcpServers": {}}')).toThrow(
      /No server found/,
    );
  });

  it("reads a long mixed value as a token, but not a URL or a word", () => {
    expect(looksSecret("REGION", "ghp_A1b2C3d4E5f6G7h8I9j0")).toBe(true);
    expect(looksSecret("BASE_URL", "https://api.example.com/v1/2024")).toBe(
      false,
    );
    expect(looksSecret("MODE", "readonly")).toBe(false);
  });
});
