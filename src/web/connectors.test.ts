import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { serializeConnector } from "../definition/write.ts";
import { GithubPoller } from "../intake/github.ts";
import {
  connectorCallRecorder,
  connectorReadKey,
  keepConnectorRead,
} from "../orchestrator/conversation-connectors.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { fakeOAuth } from "../mcp/fixtures/fake-oauth-server.ts";
import { oauthRecord } from "../orchestrator/connector-oauth.ts";
import { readSecrets } from "../secrets.ts";
import { createApp } from "./test-support.ts";

/** Harbor, a managed factory from the bundled definition, and a secrets file holding SENTRY_AUTH_TOKEN. */
async function setup(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-connectors-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const defaultDir = join(dataDir, "default");
  const harborDir = join(dataDir, "factories", "harbor");
  await cp("factory", defaultDir, { recursive: true });
  await cp("factory", harborDir, { recursive: true });
  const yaml = join(harborDir, "factory.yaml");
  await writeFile(
    yaml,
    (await readFile(yaml, "utf8")).replace(
      /repositories:\n(?: {2}- owner: .*\n {4}name: .*\n)+/,
      "repositories:\n  - owner: acme\n    name: harbor\n",
    ),
  );
  const secretsPath = join(dataDir, "secrets.env");
  await writeFile(secretsPath, "SENTRY_AUTH_TOKEN=sntryu_secret\n", {
    mode: 0o600,
  });
  const config = loadConfig({
    NAKARA_DATA_DIR: dataDir,
    NAKARA_DEFINITION_DIR: defaultDir,
    NAKARA_GITHUB_MIRROR: "false",
    NAKARA_SECRETS_FILE: secretsPath,
  });
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: () => ({ ...stubFactorySeed(), definition_dir: defaultDir }),
  });
  t.after(() => store.close());
  store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "harbor",
    name: "Harbor",
    avatar_color: "#0e7490",
    foreman_handle: "harbor",
    definition_dir: harborDir,
    definition_mode: "managed",
  });
  const registry = new FactoryRegistry(store, config);
  for (const factory of registry.factories) {
    factory.pump = async () => {};
    factory.checkRepositories = async () => {};
    assert.ok((await factory.reloadDefinition()).ok);
  }
  const app = createApp(
    registry,
    new GithubPoller(registry.factories),
    config,
    "token",
  );
  const call = async (method: string, path: string, json?: unknown) => {
    const response = await app.request(
      `http://localhost/api/${path}`,
      {
        method,
        ...(json !== undefined && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(json),
        }),
      },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } } as HttpBindings,
    );
    // biome-ignore lint/suspicious/noExplicitAny: Asserted field by field below.
    return { status: response.status, body: (await response.json()) as any };
  };
  return { call, yaml, store, registry, app, secretsPath };
}

test("adding Sentry from the catalog writes factory.yaml and waits for approval in the tab; approving applies it (#188)", async (t) => {
  const { call, yaml, registry } = await setup(t);
  const before = await call("GET", "f/harbor/connectors");
  assert.equal(before.status, 200);
  assert.equal(before.body.editable, true);
  assert.equal(before.body.catalog.length, 8);
  assert.deepEqual(before.body.servers, []);

  const added = await call("PUT", "f/harbor/connectors/sentry", {
    revision: before.body.revision,
    catalog: "sentry",
    conversation: true,
    agents: false,
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.ok(
    added.body.pending.includes("conversation · sentry · tool search_issues"),
  );
  const text = await readFile(yaml, "utf8");
  assert.match(text, /sentry:\n\s+command: npx/);
  assert.match(
    text,
    /SENTRY_AUTH_TOKEN: "\{\{SENTRY_AUTH_TOKEN\}\}"|SENTRY_AUTH_TOKEN: "{{SENTRY_AUTH_TOKEN}}"/,
  );
  assert.match(text, /secrets:[\s\S]*SENTRY_AUTH_TOKEN/);

  const waiting = await call("GET", "f/harbor/connectors");
  const sentry = waiting.body.servers[0];
  assert.equal(sentry.title, "Sentry");
  assert.equal(sentry.catalog, "sentry");
  assert.equal(sentry.status, "waiting");
  assert.equal(sentry.conversation, true);
  assert.equal(sentry.agents, false);
  assert.deepEqual(sentry.missingSecrets, []);
  assert.ok(sentry.hosts.includes("sentry.io"));
  // Never the args or env values, nor the secret.
  assert.doesNotMatch(
    JSON.stringify(waiting.body.servers),
    /sntryu|mcp-server@/,
  );

  assert.equal(
    (await call("POST", "f/harbor/definition/reach/approve")).status,
    200,
  );
  const applied = await call("GET", "f/harbor/connectors");
  assert.equal(applied.body.servers[0].status, "applied");
  assert.equal(applied.body.pending, null);
  const harbor = registry.get("harbor");
  assert.deepEqual(Object.keys(harbor?.definition?.factory.mcpServers ?? {}), [
    "sentry",
  ]);
});

test("a custom Connector names its missing secrets; tools and scope edit in place; remove takes it out (#188)", async (t) => {
  const { call, yaml, store, registry } = await setup(t);
  let revision = (await call("GET", "f/harbor/connectors")).body.revision;
  const added = await call("PUT", "f/harbor/connectors/tracker", {
    revision,
    server: {
      url: "https://mcp.tracker.test/mcp",
      headers: { Authorization: "Bearer {{TRACKER_KEY}}" },
    },
    tools: ["list_issues"],
    conversation: true,
    agents: false,
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  revision = added.body.revision;
  const listed = await call("GET", "f/harbor/connectors");
  assert.deepEqual(listed.body.servers[0].missingSecrets, ["TRACKER_KEY"]);
  assert.equal(listed.body.servers[0].target, "mcp.tracker.test");

  const edited = await call("PUT", "f/harbor/connectors/tracker", {
    revision,
    tools: ["list_issues", "get_issue"],
  });
  assert.equal(edited.status, 200);
  assert.match(
    await readFile(yaml, "utf8"),
    /tools:\s*\n?\s*-? ?\[?list_issues/,
  );
  const harbor = registry.get("harbor");
  const factoryId = harbor?.record?.id ?? 0;
  store.setKv(
    connectorReadKey(factoryId, "tracker"),
    JSON.stringify({
      connector: "tracker",
      offered: ["list_issues"],
      withheld: [{ tool: "get_issue", why: "not read-only" }],
      at: "2026-12-20T00:00:00.000Z",
    }),
  );
  const read = await call("GET", "f/harbor/connectors");
  assert.deepEqual(read.body.servers[0].tools, ["list_issues", "get_issue"]);
  assert.deepEqual(read.body.servers[0].lastRead.offered, ["list_issues"]);

  const removed = await call("DELETE", "f/harbor/connectors/tracker", {
    revision: edited.body.revision,
  });
  assert.equal(removed.status, 200);
  assert.deepEqual((await call("GET", "f/harbor/connectors")).body.servers, []);
});

test("a write tool, a stale revision, a bad name and a repo-mode factory are refused, writing nothing (#188)", async (t) => {
  const { call, yaml, registry } = await setup(t);
  const { revision } = (await call("GET", "f/harbor/connectors")).body;
  const original = await readFile(yaml, "utf8");
  const write = await call("PUT", "f/harbor/connectors/sentry", {
    revision,
    catalog: "sentry",
    tools: ["search_issues", "update_issue"],
    conversation: true,
    agents: false,
  });
  assert.equal(write.status, 422);
  assert.match(
    write.body.error.message,
    /update_issue looks like a write tool/,
  );
  assert.equal(
    (
      await call("PUT", "f/harbor/connectors/sentry", {
        revision: "stale",
        catalog: "sentry",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call("PUT", "f/harbor/connectors/nakara", {
        revision,
        catalog: "sentry",
      })
    ).status,
    400,
  );
  assert.equal(await readFile(yaml, "utf8"), original);
  // A factory whose definition lives in its repository.
  const record = registry.get("harbor")?.record;
  assert.ok(record);
  record.definition_mode = "repo";
  const readOnly = await call("PUT", "f/harbor/connectors/sentry", {
    revision,
    catalog: "sentry",
  });
  assert.equal(readOnly.status, 409);
  assert.equal((await call("GET", "f/harbor/connectors")).body.editable, false);
});

test("serializeConnector keeps the file's comments and other servers (#188)", () => {
  const text = `# The factory
name: t
mcpServers:
  # Ours
  other: { url: "https://o.test" }
secrets: [A]
`;
  const out = serializeConnector(text, "sentry", {
    server: { url: "https://mcp.sentry.test", headers: {} },
    tools: ["search_issues"],
    conversation: true,
    agents: false,
    secrets: ["A", "B"],
  });
  assert.match(out, /^# The factory/);
  assert.match(out, /# Ours\n {2}other: \{ url: "https:\/\/o.test" \}/);
  assert.match(out, /sentry:\n {4}url: https:\/\/mcp.sentry.test/);
  assert.match(out, /agents: false/);
  assert.doesNotMatch(out, /headers/);
  assert.match(out, /secrets: \[ ?A, B ?\]|secrets:\n {2}- A\n {2}- B/);
  assert.equal(
    serializeConnector(out, "sentry", null).includes("sentry"),
    false,
  );
});

test("Home adds a Connector to several factories, each waiting for its own approval; a repo-mode one is refused alone (#188)", async (t) => {
  const { call, registry } = await setup(t);
  const modes = Object.fromEntries(
    registry.factories.map((f) => [
      f.record?.slug ?? "",
      f.record?.definition_mode,
    ]),
  );
  assert.equal(modes.harbor, "managed");
  const slugs = Object.keys(modes);
  const other = slugs.find((s) => s !== "harbor") ?? "";
  const added = await call("PUT", "connectors/sentry", {
    factories: ["harbor", other, "nowhere"],
    catalog: "sentry",
    conversation: true,
    agents: false,
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const bySlug = Object.fromEntries(
    added.body.results.map((r: { slug: string }) => [r.slug, r]),
  );
  assert.equal(bySlug.harbor.ok, true);
  assert.ok(
    bySlug.harbor.pending.includes(
      "conversation · sentry · tool search_issues",
    ),
  );
  assert.equal(bySlug[other].ok, modes[other] === "managed");
  assert.equal(bySlug.nowhere.ok, false);

  const home = await call("GET", "connectors");
  assert.equal(home.status, 200);
  assert.equal(home.body.catalog.length, 8);
  const harbor = home.body.factories.find(
    (f: { slug: string }) => f.slug === "harbor",
  );
  assert.equal(harbor.servers[0].catalog, "sentry");
  assert.equal(harbor.servers[0].status, "waiting");
  assert.ok(harbor.pending.length > 0);
  assert.doesNotMatch(JSON.stringify(home.body.factories), /sntryu/);
});

test("secrets from the UI: write-only, kept mode 600, never returned; in use, not removed (#243)", async (t) => {
  const { call, store } = await setup(t);
  const secretsPath = join(
    store.repos.factories.factory("harbor")?.definition_dir ?? "",
    "..",
    "..",
    "secrets.env",
  );
  let revision = (await call("GET", "f/harbor/connectors")).body.revision;
  const added = await call("PUT", "f/harbor/connectors/tracker", {
    revision,
    server: {
      url: "https://mcp.tracker.test/mcp",
      headers: { Authorization: "Bearer {{TRACKER_KEY}}" },
    },
    tools: ["list_issues"],
    conversation: true,
    agents: false,
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  revision = added.body.revision;

  const before = await call("GET", "secrets");
  const tracker = before.body.secrets.find(
    (s: { name: string }) => s.name === "TRACKER_KEY",
  );
  assert.deepEqual(tracker, {
    name: "TRACKER_KEY",
    set: false,
    setAt: null,
    usedBy: [{ factory: "harbor", by: "tracker" }],
  });

  const put = await call("PUT", "secrets/TRACKER_KEY", { value: "trk_live_1" });
  assert.equal(put.status, 200);
  assert.equal(put.body.set, true);
  assert.ok(put.body.setAt);
  const file = await readFile(secretsPath, "utf8");
  assert.equal(
    file,
    "SENTRY_AUTH_TOKEN=sntryu_secret\nTRACKER_KEY=trk_live_1\n",
  );
  assert.equal((await stat(secretsPath)).mode & 0o777, 0o600);
  const after = await call("GET", "secrets");
  assert.doesNotMatch(JSON.stringify(after.body), /trk_live_1|sntryu_secret/);
  assert.deepEqual(
    (await call("GET", "f/harbor/connectors")).body.servers[0].missingSecrets,
    [],
  );

  assert.equal(
    (await call("PUT", "secrets/bad-name", { value: "x" })).status,
    400,
  );
  assert.equal(
    (await call("PUT", "secrets/TRACKER_KEY", { value: "a\nb" })).status,
    400,
  );
  const inUse = await call("DELETE", "secrets/TRACKER_KEY");
  assert.equal(inUse.status, 409);
  assert.match(inUse.body.error.message, /tracker in harbor/);

  // Once nothing refers to it, it goes.
  await call("DELETE", "f/harbor/connectors/tracker", { revision });
  const removed = await call("DELETE", "secrets/TRACKER_KEY");
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(
    await readFile(secretsPath, "utf8"),
    "SENTRY_AUTH_TOKEN=sntryu_secret\n",
  );
});

test("Test names a missing secret before any sandbox starts; a draft is tested the same way (#243)", async (t) => {
  const { call, store } = await setup(t);
  const revision = (await call("GET", "f/harbor/connectors")).body.revision;
  await call("PUT", "f/harbor/connectors/tracker", {
    revision,
    server: {
      url: "https://mcp.tracker.test/mcp",
      headers: { Authorization: "Bearer {{TRACKER_KEY}}" },
    },
    tools: ["list_issues"],
    conversation: true,
    agents: false,
  });
  const tested = await call("POST", "f/harbor/connectors/tracker/test");
  assert.equal(tested.status, 200);
  assert.equal(tested.body.test, true);
  assert.equal(
    tested.body.explain,
    "The secret TRACKER_KEY is missing: paste its value and save it.",
  );
  // Kept as the Connector's last read.
  const harbor = store.repos.factories.factory("harbor");
  assert.match(
    store.getKv(connectorReadKey(harbor?.id ?? 0, "tracker")) ?? "",
    /"test":true/,
  );
  assert.equal(
    (await call("GET", "f/harbor/connectors")).body.servers[0].lastRead.test,
    true,
  );

  const draft = await call("POST", "f/harbor/connectors/test", {
    name: "linear",
    catalog: "linear",
  });
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  assert.match(draft.body.explain, /The secret \w+ is missing/);
  assert.equal(
    (await call("POST", "f/harbor/connectors/nope/test")).status,
    404,
  );
});

test("health and usage: waiting, untested, ok, failing since; calls by tool and the Conversations that made them (#243)", async (t) => {
  const { call, store } = await setup(t);
  const before = await call("GET", "f/harbor/connectors");
  await call("PUT", "f/harbor/connectors/sentry", {
    revision: before.body.revision,
    catalog: "sentry",
    conversation: true,
    agents: false,
  });
  let sentry = (await call("GET", "f/harbor/connectors")).body.servers[0];
  assert.equal(sentry.health, "waiting");
  assert.equal(sentry.usage.calls, 0);
  await call("POST", "f/harbor/definition/reach/approve");
  sentry = (await call("GET", "f/harbor/connectors")).body.servers[0];
  assert.equal(sentry.health, "untested");
  assert.deepEqual((await call("GET", "status")).body.connectors, {
    total: 1,
    ok: 0,
    untested: 1,
    failing: [],
  });

  const harbor = store.repos.factories.factory("harbor")?.id ?? 0;
  const { conversation } = store.repos.conversations.start(
    harbor,
    "What broke?",
  );
  const turn = connectorCallRecorder(
    store,
    { id: 41, factoryId: harbor, conversationId: conversation.id },
    ["sentry"],
  );
  turn.onUse("mcp__sentry__search_issues");
  turn.onUse("mcp__sentry__search_issues");
  turn.onUse("mcp__sentry__whoami");
  turn.onError("mcp__sentry__whoami");
  turn.onUse("mcp__nakara__report");
  turn.onUse("Read");
  const agent = connectorCallRecorder(
    store,
    { id: 42, factoryId: harbor, conversationId: null },
    ["sentry"],
  );
  agent.onUse("mcp__sentry__get_issue_details");

  keepConnectorRead(store, harbor, {
    connector: "sentry",
    offered: ["search_issues"],
    withheld: [],
    at: "2026-12-24T09:00:00.000Z",
  });
  sentry = (await call("GET", "f/harbor/connectors")).body.servers[0];
  assert.equal(sentry.health, "ok");
  assert.equal(sentry.healthSince, "2026-12-24T09:00:00.000Z");
  assert.deepEqual(sentry.usage, {
    calls: 4,
    errors: 1,
    byTool: [
      { tool: "search_issues", calls: 2, errors: 0 },
      { tool: "get_issue_details", calls: 1, errors: 0 },
      { tool: "whoami", calls: 1, errors: 1 },
    ],
    conversations: [
      { id: conversation.id, at: sentry.usage.conversations[0]?.at },
    ],
    conversationCount: 1,
    agentRuns: 1,
  });

  for (const at of ["2026-12-24T09:14:00.000Z", "2026-12-24T09:30:00.000Z"])
    keepConnectorRead(store, harbor, {
      connector: "sentry",
      offered: [],
      withheld: [],
      error: "HTTP 401",
      at,
    });
  sentry = (await call("GET", "f/harbor/connectors")).body.servers[0];
  assert.equal(sentry.health, "failing");
  assert.equal(sentry.healthSince, "2026-12-24T09:14:00.000Z");
  assert.deepEqual((await call("GET", "status")).body.connectors, {
    total: 1,
    ok: 0,
    untested: 0,
    failing: [
      {
        factory: "harbor",
        name: "sentry",
        title: "Sentry",
        since: "2026-12-24T09:14:00.000Z",
      },
    ],
  });
});

test("a failing Connector shows once in the Inbox: dismissed, it stays away until it recovers and fails again (#243, Q6)", async (t) => {
  const { call, store } = await setup(t);
  const harbor = store.repos.factories.factory("harbor")?.id ?? 0;
  const read = (at: string, error?: string) =>
    keepConnectorRead(store, harbor, {
      connector: "sentry",
      offered: error ? [] : ["search_issues"],
      withheld: [],
      ...(error && { error }),
      at,
    });
  const cards = async () => (await call("GET", "inbox")).body.connectors;
  read("2026-12-24T09:00:00.000Z");
  assert.deepEqual(await cards(), []);
  read("2026-12-24T09:14:00.000Z", "HTTP 401");
  const base = (await call("GET", "inbox")).body.counts.all;
  assert.deepEqual(await cards(), [
    {
      factory: "harbor",
      connector: "sentry",
      reason: "HTTP 401",
      since: "2026-12-24T09:14:00.000Z",
    },
  ]);
  assert.equal(
    (await call("POST", "inbox/connectors/harbor/sentry/dismiss")).status,
    200,
  );
  assert.deepEqual(await cards(), []);
  assert.equal((await call("GET", "inbox")).body.counts.all, base - 1);
  read("2026-12-24T09:30:00.000Z", "HTTP 401");
  assert.deepEqual(await cards(), []);
  read("2026-12-24T10:00:00.000Z");
  read("2026-12-24T11:00:00.000Z", "HTTP 500");
  assert.equal((await cards())[0]?.since, "2026-12-24T11:00:00.000Z");
  assert.equal(
    (await call("POST", "inbox/connectors/harbor/nope/dismiss")).status,
    404,
  );
});

test("OAuth: the catalog's hosted server names its token by secret; sign-in, the callback and sign-out work through the API (#243, slice 3)", async (t) => {
  const { call, yaml, store, app, secretsPath } = await setup(t);
  const fake = await fakeOAuth();
  t.after(() => fake.close());

  // Linear signed in with OAuth: the hosted server, its header naming the token.
  let revision = (await call("GET", "f/harbor/connectors")).body.revision;
  const linear = await call("PUT", "f/harbor/connectors/linear", {
    revision,
    catalog: "linear",
    oauth: true,
    conversation: true,
    agents: false,
  });
  assert.equal(linear.status, 200, JSON.stringify(linear.body));
  const text = await readFile(yaml, "utf8");
  assert.match(text, /url: https:\/\/mcp\.linear\.app\/mcp/);
  assert.match(text, /Bearer \{\{LINEAR_OAUTH_ACCESS\}\}/);
  assert.doesNotMatch(text, /LINEAR_API_KEY|OAUTH_REFRESH/);
  let listed = (await call("GET", "f/harbor/connectors")).body.servers;
  assert.deepEqual(listed[0].secrets, ["LINEAR_OAUTH_ACCESS"]);
  assert.deepEqual(listed[0].oauth, {
    signedIn: false,
    expiresAt: null,
    signedInAt: null,
    problem: null,
  });
  // Sentry's stdio server signs in otherwise.
  assert.equal(
    (await call("POST", "f/harbor/connectors/linear-nope/oauth")).status,
    404,
  );

  // A server at the fake vendor, signed in end to end.
  revision = (await call("GET", "f/harbor/connectors")).body.revision;
  assert.equal(
    (
      await call("PUT", "f/harbor/connectors/tracker", {
        revision,
        server: {
          url: fake.mcpUrl,
          headers: { Authorization: "Bearer {{TRACKER_OAUTH_ACCESS}}" },
        },
        tools: ["list_issues"],
        conversation: true,
        agents: false,
      })
    ).status,
    200,
  );
  const started = await call("POST", "f/harbor/connectors/tracker/oauth");
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const consent = new URL(started.body.url);
  assert.equal(
    consent.searchParams.get("redirect_uri"),
    "http://localhost:7788/api/connectors/oauth/callback",
  );
  const back = fake.approve(started.body.url);
  const request = (path: string) =>
    app.request(`http://localhost/api/${path}`, {}, {
      incoming: { socket: { remoteAddress: "127.0.0.1" } },
    } as HttpBindings);
  const callback = await request(
    `connectors/oauth/callback?code=${back.code}&state=${back.state}`,
  );
  assert.equal(callback.status, 302);
  assert.equal(
    callback.headers.get("location"),
    "/f/harbor/connectors#connector-tracker",
  );
  const stored = await readSecrets(secretsPath);
  assert.equal(stored.TRACKER_OAUTH_ACCESS, "access-1");
  assert.equal(stored.TRACKER_OAUTH_REFRESH, "refresh-1");
  listed = (await call("GET", "f/harbor/connectors")).body.servers;
  const tracker = listed.find((s: { name: string }) => s.name === "tracker");
  assert.equal(tracker.oauth.signedIn, true);
  assert.deepEqual(tracker.missingSecrets, []);
  // No token in any response.
  assert.doesNotMatch(JSON.stringify(listed), /access-1|refresh-1/);

  // The same link again, or a refusal at the vendor, is a page that says so.
  const reused = await request(
    `connectors/oauth/callback?code=${back.code}&state=${back.state}`,
  );
  assert.equal(reused.status, 400);
  assert.match(await reused.text(), /not one Nakara started/);
  const denied = await request(
    "connectors/oauth/callback?error=access_denied&error_description=%3Cb%3Eno%3C%2Fb%3E",
  );
  assert.equal(denied.status, 400);
  assert.match(await denied.text(), /did not finish: &lt;b&gt;no&lt;\/b&gt;/);

  const out = await call("POST", "f/harbor/connectors/tracker/sign-out");
  assert.deepEqual(out.body, { revoked: true });
  assert.equal(
    (await readSecrets(secretsPath)).TRACKER_OAUTH_ACCESS,
    undefined,
  );
  const harbor = store.repos.factories.factory("harbor")?.id ?? 0;
  assert.equal(oauthRecord(store, harbor, "tracker"), null);
});

test("the MCP Registry is searched from the host, unless offline; a Connector from it or a paste is unverified until a good read (#243, slice 4)", async (t) => {
  const { call, store, registry } = await setup(t);
  assert.equal((await call("GET", "connectors/registry?q=s")).status, 400);
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    asked.push(String(url));
    return new Response(
      JSON.stringify({
        servers: [
          {
            server: {
              name: "com.example/tracker-mcp",
              version: "1.2.0",
              packages: [
                {
                  registryType: "npm",
                  identifier: "tracker-mcp",
                  transport: { type: "stdio" },
                  environmentVariables: [
                    { name: "TRACKER_TOKEN", isSecret: true },
                  ],
                },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  });
  const found = await call("GET", "connectors/registry?q=tracker");
  assert.equal(found.status, 200, JSON.stringify(found.body));
  assert.match(
    asked[0] ?? "",
    /registry\.modelcontextprotocol\.io\/v0\/servers\?search=tracker/,
  );
  assert.deepEqual(found.body.entries[0].options[0].server, {
    command: "npx",
    args: ["-y", "tracker-mcp@1.2.0"],
    env: { TRACKER_TOKEN: "{{TRACKER_TOKEN}}" },
  });
  (registry.config as { offline: boolean }).offline = true;
  const offline = await call("GET", "connectors/registry?q=tracker2");
  assert.equal(offline.status, 409);
  assert.match(offline.body.error.message, /NAKARA_OFFLINE/);
  assert.equal(asked.length, 1);

  // Saved with its origin: unverified until a read serves tools.
  const revision = (await call("GET", "f/harbor/connectors")).body.revision;
  assert.equal(
    (
      await call("PUT", "f/harbor/connectors/tracker", {
        revision,
        origin: "registry",
        server: found.body.entries[0].options[0].server,
        tools: ["list_issues"],
        egress: ["registry.npmjs.org"],
        conversation: true,
        agents: false,
      })
    ).status,
    200,
  );
  const unverified = async () =>
    (await call("GET", "f/harbor/connectors")).body.servers.find(
      (s: { name: string }) => s.name === "tracker",
    ).unverified;
  assert.equal(await unverified(), true);
  const harbor = store.repos.factories.factory("harbor")?.id ?? 0;
  const read = (error?: string) =>
    keepConnectorRead(store, harbor, {
      connector: "tracker",
      offered: error ? [] : ["list_issues"],
      withheld: [],
      ...(error && { error }),
      at: new Date().toISOString(),
    });
  read("HTTP 401");
  assert.equal(await unverified(), true);
  read();
  assert.equal(await unverified(), false);
  read("HTTP 500");
  assert.equal(await unverified(), false, "verified once is verified");
});
