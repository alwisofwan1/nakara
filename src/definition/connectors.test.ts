import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { turnConnectors } from "../orchestrator/conversation-connectors.ts";
import { connectorsOf } from "./connectors.ts";
import { loadDefinition } from "./load.ts";
import { reachOf, widening } from "./reach.ts";

const defaults = { kind: "claude" as const, model: undefined };

async function tree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nakara-connectors-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const RUNNER =
  "platform: { os: linux, linux: { dockerImage: ubuntu:24.04 } }\negress: { allow: [api.anthropic.com] }\n";
const FOREMAN = "---\nagentType: FOREMAN\n---\nLead.";

const factory = (
  servers: string,
  secrets = "[SENTRY_TOKEN]",
) => `schemaVersion: v1alpha1
name: t
repositories: [{ owner: o, name: r }]
agentDefaults: { model: auto, runner: std }
secrets: ${secrets}
mcpServers:
${servers}
`;

const SENTRY = `  sentry:
    url: https://mcp.sentry.test/mcp
    headers: { Authorization: "Bearer {{SENTRY_TOKEN}}" }
    tools: [search_issues, get_issue]
    conversation: true
    agents: false
`;

async function load(files: Record<string, string>) {
  return loadDefinition(
    await tree({
      "runners/std.yaml": RUNNER,
      "agents/boss/agent.md": FOREMAN,
      ...files,
    }),
    defaults,
  );
}

test("a factory server marked conversation is a Connector, kept from agents with agents: false (#188)", async () => {
  const result = await load({ "factory.yaml": factory(SENTRY) });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.errors));
  const def = result.definition;
  assert.deepEqual(
    connectorsOf(def).map((c) => [c.name, c.tools, c.hosts]),
    [["sentry", ["search_issues", "get_issue"], ["mcp.sentry.test"]]],
  );
  // Not in the runner's egress, yet no error: agents do not get it.
  assert.deepEqual(Object.keys(def.foreman.mcpServers), []);
  assert.deepEqual(
    reachOf(def).filter((l) => l.startsWith("conversation")),
    [
      "conversation · egress mcp.sentry.test",
      "conversation · sentry · header Authorization",
      "conversation · sentry · tool get_issue",
      "conversation · sentry · tool search_issues",
      "conversation · sentry · url https://mcp.sentry.test/mcp",
    ],
  );
});

test("marking a server agents already had for the Conversation widens reach (#188)", async () => {
  const shared = SENTRY.replace("    agents: false\n", "");
  const before = await load({
    "factory.yaml": factory(shared.replace("    conversation: true\n", "")),
    "runners/std.yaml": RUNNER.replace(
      "api.anthropic.com",
      "api.anthropic.com, mcp.sentry.test",
    ),
  });
  const after = await load({
    "factory.yaml": factory(shared),
    "runners/std.yaml": RUNNER.replace(
      "api.anthropic.com",
      "api.anthropic.com, mcp.sentry.test",
    ),
  });
  assert.ok(before.ok && after.ok);
  assert.ok(
    widening(reachOf(before.definition), reachOf(after.definition)).includes(
      "conversation · sentry · tool search_issues",
    ),
  );
});

test("a Connector lists its tools, none a write, and its secrets are the factory's (#188)", async () => {
  const result = await load({
    "factory.yaml": factory(
      `  sentry:
    url: https://mcp.sentry.test/mcp
    headers: { Authorization: "Bearer {{SENTRY_TOKEN}}" }
    tools: [search_issues, update_issue]
    conversation: true
    agents: false
  linear:
    url: https://mcp.linear.test
    conversation: true
    agents: false
`,
      "[]",
    ),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(!result.ok && result.errors.map((e) => e.message), [
    "mcpServers.sentry: update_issue looks like a write tool, and a Conversation never writes (ADR 0007); remove it from tools",
    "mcpServers.sentry: {{SENTRY_TOKEN}} is not in the factory's secrets, which a Connector reads; declare it under secrets",
    "mcpServers.linear: a Connector needs a tools list naming what a Conversation may read",
  ]);
});

test("only a factory's own server may be a Connector (#188)", async () => {
  const result = await load({
    "factory.yaml": factory("  {}\n").replace("mcpServers:\n  {}\n", ""),
    "agents/own/agent.md": `---
mcpServers:
  sentry: { url: "https://mcp.sentry.test", tools: [search_issues], conversation: true }
---
Own.`,
  });
  assert.equal(result.ok, false);
  assert.match(
    !result.ok ? (result.errors[0]?.message ?? "") : "",
    /conversation is for a factory's servers only/,
  );
});

test("a turn gets each Connector through the gate with its secrets; a missing secret leaves it out (#188)", async () => {
  const result = await load({
    "factory.yaml": factory(
      `${SENTRY}  linear:
    url: https://mcp.linear.test
    headers: { Authorization: "{{LINEAR_KEY}}" }
    tools: [list_issues]
    conversation: true
    agents: false
`,
      "[SENTRY_TOKEN, LINEAR_KEY]",
    ),
  });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.errors));
  const dir = await mkdtemp(join(tmpdir(), "nakara-turn-"));
  const secretsPath = join(dir, "secrets.env");
  await writeFile(secretsPath, "SENTRY_TOKEN=s3cr3t\n", { mode: 0o600 });
  const turn = await turnConnectors(result.definition, secretsPath, dir);
  assert.deepEqual(Object.keys(turn.mcp), ["sentry"]);
  assert.deepEqual(turn.allowed, [
    "mcp__sentry__search_issues",
    "mcp__sentry__get_issue",
  ]);
  assert.deepEqual(turn.hosts, ["mcp.sentry.test"]);
  assert.deepEqual(turn.secrets, ["s3cr3t"]);
  const env = (turn.mcp.sentry as { env: Record<string, string> }).env;
  assert.deepEqual(JSON.parse(env.NAKARA_CONNECTOR ?? "{}").server, {
    type: "http",
    url: "https://mcp.sentry.test/mcp",
    headers: { Authorization: "Bearer s3cr3t" },
  });
  assert.equal(turn.failed[0]?.connector, "linear");
  assert.match(turn.failed[0]?.error ?? "", /LINEAR_KEY/);
  assert.equal(await readFile(secretsPath, "utf8"), "SENTRY_TOKEN=s3cr3t\n");
});

test("without the Foreman's sandbox a turn gets no Connector, and the definition warns (#188)", async () => {
  const result = await load({
    "factory.yaml": factory(SENTRY),
    "runners/std.yaml": "platform: { os: linux }\n",
  });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.errors));
  assert.ok(
    result.warnings.some((w) =>
      /Conversations read through no Connector/.test(w.message),
    ),
  );
  const dir = await mkdtemp(join(tmpdir(), "nakara-turn-"));
  const turn = await turnConnectors(result.definition, join(dir, "none"), dir);
  assert.deepEqual(turn.mcp, {});
});
