import assert from "node:assert/strict";
import { test } from "node:test";

import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { GithubPoller } from "../intake/github.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { CallLimiter } from "./mcp.ts";
import { createApp } from "./server.ts";

const HOST = "localhost:7788";
const OPERATOR = "s3cret";

function fixture() {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const config = loadConfig({ NAKARA_GITHUB_MIRROR: "false" });
  const registry = new FactoryRegistry(store, config);
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    OPERATOR,
  );
  const loopback = {
    incoming: { socket: { remoteAddress: "127.0.0.1" } },
  } as HttpBindings;
  let id = 0;
  /** One JSON-RPC request to /mcp with `token`, and its status and answer. */
  const rpc = async (
    token: string,
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) => {
    const res = await app.request(
      "/mcp",
      {
        method: "POST",
        headers: {
          host: HOST,
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      },
      loopback,
    );
    const text = await res.text();
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : null) as {
        result?: {
          tools?: { name: string; annotations?: { readOnlyHint?: boolean } }[];
          content?: { text: string }[];
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        };
        error?: { message: string };
      } | null,
    };
  };
  const call = async (token: string, name: string, args = {}) =>
    (await rpc(token, "tools/call", { name, arguments: args })).body?.result;
  const get = (path: string, token: string) =>
    app.request(
      path,
      { headers: { host: HOST, authorization: `Bearer ${token}` } },
      loopback,
    );
  return { store, registry, app, rpc, call, get };
}

const INIT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "claude-code", version: "1" },
};

test("an Access Token proves the Operator on /mcp only, and a read token lists only read tools", async () => {
  const { store, rpc, get } = fixture();
  try {
    const { value, token } = store.repos.accessTokens.createToken({
      name: "laptop",
      scope: "read",
    });
    assert.match(value, /^nk_/);
    const init = await rpc(value, "initialize", INIT);
    assert.equal(init.status, 200);
    const listed = await rpc(value, "tools/list");
    const tools = listed.body?.result?.tools ?? [];
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "factory_status",
      "get_conversation",
      "get_work_item",
      "inbox",
      "list_factories",
      "list_pull_requests",
      "list_work_items",
      "report",
      "search_conversations",
    ]);
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
    // The client that last used it is kept, and when.
    const used = store.repos.accessTokens.token(token.id);
    assert.equal(used?.lastClient, "claude-code");
    assert.ok(used?.lastUsedAt);
    // Elsewhere it is no proof (Q1).
    assert.equal((await get("/api/items", value)).status, 401);
    assert.equal((await get("/api/access-tokens", value)).status, 401);
    // The Operator's own token works on both.
    assert.equal((await rpc(OPERATOR, "tools/list")).status, 200);
    assert.equal((await get("/api/access-tokens", OPERATOR)).status, 200);
  } finally {
    store.close();
  }
});

test("a revoked, expired or unknown token is refused, and so is a foreign Origin", async () => {
  const { store, rpc } = fixture();
  try {
    const revoked = store.repos.accessTokens.createToken({
      name: "old",
      scope: "act",
    });
    store.repos.accessTokens.revokeToken(revoked.token.id);
    const expired = store.repos.accessTokens.createToken({
      name: "short",
      scope: "act",
      expiresAt: "2000-01-01T00:00:00.000Z",
    });
    for (const value of [revoked.value, expired.value, "nk_nope", "wrong"])
      assert.equal((await rpc(value, "tools/list")).status, 401, value);
    const live = store.repos.accessTokens.createToken({
      name: "live",
      scope: "act",
    });
    const foreign = await rpc(
      live.value,
      "tools/list",
      {},
      {
        origin: "https://evil.example",
      },
    );
    assert.equal(foreign.status, 403);
    const unknownHost = await rpc(
      live.value,
      "tools/list",
      {},
      {
        host: "evil.example",
      },
    );
    assert.equal(unknownHost.status, 403);
  } finally {
    store.close();
  }
});

test("a token listing factories sees only those; another factory's item is not found", async () => {
  const { store, call } = fixture();
  try {
    const harbor = store.repos.factories.createFactory({
      ...stubFactorySeed(),
      slug: "harbor",
      name: "Harbor",
    });
    const home = store.repos.factories.defaultFactory();
    const ours = store.createItem({
      title: "Fix the dock",
      request: "r",
      source: "manual",
      factoryId: harbor.id,
    });
    const theirs = store.createItem({
      title: "Add login",
      request: "r",
      source: "manual",
      factoryId: home.id,
    });
    store.addApproval(ours.id, "spec", "Approve the dock spec?", null);
    const { value } = store.repos.accessTokens.createToken({
      name: "harbor only",
      scope: "read",
      factories: ["harbor"],
    });

    const factories = await call(value, "list_factories");
    assert.deepEqual(
      (
        (factories?.structuredContent?.factories ?? []) as { slug: string }[]
      ).map((f) => f.slug),
      ["harbor"],
    );
    const items = await call(value, "list_work_items");
    assert.deepEqual(
      ((items?.structuredContent?.items ?? []) as { id: number }[]).map(
        (i) => i.id,
      ),
      [ours.id],
    );
    const mine = await call(value, "get_work_item", { id: ours.id });
    assert.equal(mine?.isError, undefined);
    assert.match(mine?.content?.[0]?.text ?? "", /Fix the dock/);
    const other = await call(value, "get_work_item", { id: theirs.id });
    assert.equal(other?.isError, true);
    assert.match(other?.content?.[0]?.text ?? "", /not found/);
    const otherFactory = await call(value, "factory_status", {
      factory: home.slug,
    });
    assert.equal(otherFactory?.isError, true);

    const inbox = await call(value, "inbox");
    assert.match(inbox?.content?.[0]?.text ?? "", /Fix the dock/);
    assert.doesNotMatch(inbox?.content?.[0]?.text ?? "", /Add login/);
  } finally {
    store.close();
  }
});

test("GET /mcp answers 405: there is no stream to open", async () => {
  const { store, app } = fixture();
  try {
    const res = await app.request(
      "/mcp",
      { headers: { host: HOST, authorization: `Bearer ${OPERATOR}` } },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } } as HttpBindings,
    );
    assert.equal(res.status, 405);
  } finally {
    store.close();
  }
});

test("the limiter counts calls per caller in a sliding minute", () => {
  let at = 0;
  const limiter = new CallLimiter(3, () => at);
  assert.equal(limiter.take("a", 2), 0);
  assert.equal(limiter.take("a", 1), 0);
  const wait = limiter.take("a", 1);
  assert.ok(wait > 0 && wait <= 60, String(wait));
  // Another caller has its own window.
  assert.equal(limiter.take("b", 3), 0);
  at = 60_001;
  assert.equal(limiter.take("a", 3), 0);
});

test("the Access Token API makes a token once, lists it without its value, and revokes it", async () => {
  const { store, app } = fixture();
  try {
    const send = (method: string, path: string, body?: unknown) =>
      app.request(
        path,
        {
          method,
          headers: {
            host: HOST,
            authorization: `Bearer ${OPERATOR}`,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        {
          incoming: { socket: { remoteAddress: "127.0.0.1" } },
        } as HttpBindings,
      );
    const made = await send("POST", "/api/access-tokens", {
      name: "Cursor",
      scope: "act",
    });
    assert.equal(made.status, 201);
    const { value, token } = (await made.json()) as {
      value: string;
      token: { id: number };
    };
    assert.match(value, /^nk_/);
    const listed = await (await send("GET", "/api/access-tokens")).text();
    assert.ok(!listed.includes(value));
    assert.ok(!listed.includes("hash"));
    assert.equal(
      (
        await send("POST", "/api/access-tokens", {
          name: "x",
          scope: "read",
          factories: ["nope"],
        })
      ).status,
      400,
    );
    assert.equal(
      (await send("DELETE", `/api/access-tokens/${token.id}`)).status,
      200,
    );
    assert.equal(store.repos.accessTokens.verifyToken(value), undefined);
  } finally {
    store.close();
  }
});
