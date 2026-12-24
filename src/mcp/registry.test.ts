import assert from "node:assert/strict";
import { test } from "node:test";

import { registryEntry, searchRegistry } from "./registry.ts";

// Sentry's entry as the Registry served it (2026-12-25), trimmed.
const SENTRY = {
  server: {
    name: "io.github.getsentry/sentry-mcp",
    title: "Sentry",
    description: "MCP server for Sentry",
    repository: {
      url: "https://github.com/getsentry/toolkit",
      source: "github",
    },
    version: "4.9.0",
    websiteUrl: "https://mcp.sentry.dev",
    packages: [
      {
        registryType: "npm",
        identifier: "@sentry/mcp-server",
        version: "4.9.0",
        transport: { type: "stdio" },
        environmentVariables: [
          {
            name: "SENTRY_AUTH_TOKEN",
            description: "Sentry auth token.",
            isSecret: true,
          },
          { name: "SENTRY_HOST", description: "Self-hosted hostname." },
        ],
      },
    ],
    remotes: [{ type: "streamable-http", url: "https://mcp.sentry.dev/mcp" }],
  },
};

test("a Registry entry becomes pinned options: the package over stdio, and its hosted URL (#243, slice 4)", () => {
  const entry = registryEntry(SENTRY);
  assert.ok(entry);
  assert.equal(entry.publisher, "io.github.getsentry");
  assert.equal(entry.version, "4.9.0");
  assert.equal(entry.repository, "https://github.com/getsentry/toolkit");
  assert.deepEqual(entry.options, [
    {
      label: "npm · stdio",
      server: {
        command: "npx",
        args: ["-y", "@sentry/mcp-server@4.9.0"],
        // An optional value with no default stays out.
        env: { SENTRY_AUTH_TOKEN: "{{SENTRY_AUTH_TOKEN}}" },
      },
      secrets: [{ name: "SENTRY_AUTH_TOKEN", where: "Sentry auth token." }],
      hosts: ["registry.npmjs.org"],
    },
    {
      label: "hosted · streamable-http",
      server: { url: "https://mcp.sentry.dev/mcp", headers: {} },
      secrets: [],
      hosts: [],
    },
  ]);
  assert.deepEqual(entry.unsupported, []);
});

test("headers, pypi, required values and what Nakara cannot run", () => {
  const entry = registryEntry({
    name: "com.example/tracker",
    version: "2.1.0",
    packages: [
      {
        registryType: "pypi",
        identifier: "tracker-mcp",
        transport: { type: "stdio" },
        packageArguments: [
          { type: "named", name: "--read-only", value: "true" },
          { type: "positional", value: "serve" },
        ],
        environmentVariables: [
          { name: "tracker-region", isRequired: true },
          { name: "LOG_LEVEL", default: "warn" },
        ],
      },
      {
        registryType: "oci",
        identifier: "ghcr.io/x/y",
        transport: { type: "stdio" },
      },
    ],
    remotes: [
      {
        type: "streamable-http",
        url: "https://tracker.example.com/mcp",
        headers: [
          { name: "Authorization", isSecret: true, description: "An API key." },
          { name: "X-Org", value: "acme" },
        ],
      },
      { type: "sse", url: "https://tracker.example.com/sse" },
    ],
  });
  assert.ok(entry);
  assert.deepEqual(entry.options[0]?.server, {
    command: "uvx",
    args: ["tracker-mcp==2.1.0", "--read-only", "true", "serve"],
    env: { "tracker-region": "{{TRACKER_TRACKER_REGION}}", LOG_LEVEL: "warn" },
  });
  assert.deepEqual(entry.options[1]?.server, {
    url: "https://tracker.example.com/mcp",
    headers: {
      Authorization: "Bearer {{TRACKER_AUTHORIZATION}}",
      "X-Org": "acme",
    },
  });
  assert.deepEqual(entry.unsupported, ["oci · stdio", "hosted · sse"]);
  assert.equal(registryEntry({ name: "no-version" }), null);
});

test("search asks for the latest versions and caches each query for 10 minutes", async () => {
  const asked: string[] = [];
  let clock = 0;
  const other = {
    server: { name: "com.0xpi.sdsentry/sds-lookup", version: "1.0.0" },
  };
  const fake = (async (url: URL) => {
    asked.push(String(url));
    return new Response(JSON.stringify({ servers: [other, SENTRY] }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  const options = {
    fetch: fake,
    now: () => clock,
    base: "https://registry.test",
  };
  const first = await searchRegistry("Sentry ", options);
  // The entry whose title is the query comes before a mere substring match.
  assert.equal(first[0]?.name, "io.github.getsentry/sentry-mcp");
  assert.equal(first[1]?.name, "com.0xpi.sdsentry/sds-lookup");
  assert.equal(
    asked[0],
    "https://registry.test/v0/servers?search=sentry&version=latest&limit=30",
  );
  clock = 9 * 60_000;
  await searchRegistry("sentry", options);
  assert.equal(asked.length, 1);
  clock = 11 * 60_000;
  await searchRegistry("sentry", options);
  assert.equal(asked.length, 2);
  const down = (async () =>
    new Response("", { status: 503 })) as unknown as typeof fetch;
  await assert.rejects(
    searchRegistry("other", { fetch: down, base: "https://registry.test" }),
    /HTTP 503/,
  );
});
