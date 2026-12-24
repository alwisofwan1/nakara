import assert from "node:assert/strict";
import { test } from "node:test";

import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { GithubPoller } from "../intake/github.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { readItem } from "./item-detail.ts";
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

// ---------- slice 2: the Operator's actions ----------

test("an act token lists the actions; nothing merges; a read token has none", async () => {
  const { store, rpc } = fixture();
  try {
    const act = store.repos.accessTokens.createToken({
      name: "a",
      scope: "act",
    });
    const read = store.repos.accessTokens.createToken({
      name: "r",
      scope: "read",
    });
    const names = async (value: string) =>
      ((await rpc(value, "tools/list")).body?.result?.tools ?? []).map(
        (t) => t.name,
      );
    const acts = await names(act.value);
    for (const tool of [
      "ask_foreman",
      "create_work_item",
      "work_item_from_conversation",
      "approve_spec",
      "request_changes",
      "answer_question",
      "retry",
      "raise_budget",
      "stop",
      "cancel_work_item",
    ])
      assert.ok(acts.includes(tool), tool);
    assert.ok(!acts.some((name) => /merge/.test(name)));
    assert.ok(!(await names(read.value)).includes("approve_spec"));
    // The Operator's own proof acts too.
    assert.ok((await names(OPERATOR)).includes("approve_spec"));
  } finally {
    store.close();
  }
});

test("approve_spec approves once, shows the token on the thread, and says so the second time", async () => {
  const { store, call } = fixture();
  try {
    const item = store.createItem({
      title: "Add login",
      request: "r",
      source: "manual",
    });
    store.addApproval(item.id, "spec", "Approve the login spec?", null);
    const { value } = store.repos.accessTokens.createToken({
      name: "Claude Code (laptop)",
      scope: "act",
    });
    const first = await call(value, "approve_spec", { id: item.id });
    assert.equal(first?.isError, undefined, first?.content?.[0]?.text);
    assert.equal(store.approvals(item.id)[0]?.status, "approved");
    const said = store.messages(item.id).at(-1);
    assert.deepEqual(JSON.parse(said?.meta ?? "{}"), {
      via: "Claude Code (laptop)",
    });
    const entry = readItem(store, item.id)?.conversation.find(
      (e) => e.kind === "message" && e.via,
    );
    assert.equal(
      entry?.kind === "message" ? entry.via : undefined,
      "Claude Code (laptop)",
    );
    const second = await call(value, "approve_spec", { id: item.id });
    assert.equal(second?.isError, true);
    assert.match(second?.content?.[0]?.text ?? "", /No spec waits/);
    // A question is answered with answer_question, not approve_spec.
    store.addApproval(item.id, "question", "Which repo?", null);
    const answered = await call(value, "answer_question", {
      id: item.id,
      answer: "nakara",
    });
    assert.equal(answered?.isError, undefined, answered?.content?.[0]?.text);
    assert.equal(
      store.approvals(item.id).find((a) => a.kind === "question")?.answer,
      "nakara",
    );
  } finally {
    store.close();
  }
});

test("create_work_item goes through New work's Policy, and an item it makes has the intake mcp", async () => {
  const { store, registry, call } = fixture();
  try {
    const { value } = store.repos.accessTokens.createToken({
      name: "cursor",
      scope: "act",
    });
    const home = store.repos.factories.defaultFactory();
    // No definition is loaded yet: New work's own refusal comes back.
    const refused = await call(value, "create_work_item", {
      factory: home.slug,
      title: "Add retry",
      request: "r",
    });
    assert.equal(refused?.isError, true);
    assert.match(
      refused?.content?.[0]?.text ?? "",
      /No valid factory definition/,
    );

    assert.ok((await registry.default.reloadDefinition()).ok);
    registry.default.pump = async () => {};
    const made = await call(value, "create_work_item", {
      factory: home.slug,
      title: "Add retry",
      request: "When a run fails, offer Retry.",
    });
    assert.equal(made?.isError, undefined, made?.content?.[0]?.text);
    const id = (made?.structuredContent?.item as { id: number } | undefined)
      ?.id as number;
    const item = store.item(id);
    assert.equal(item?.source, "mcp");
    assert.match(item?.source_ref ?? "", /^mcp:cursor:/);
    // A second one from the same token is its own item (source_ref is unique).
    const again = await call(value, "create_work_item", {
      factory: home.slug,
      title: "Add retry 2",
      request: "r",
    });
    assert.equal(again?.isError, undefined, again?.content?.[0]?.text);
  } finally {
    store.close();
  }
});

test("ask_foreman starts a Conversation via the token, returns answering at wait 0, and holds 2 asks a minute", async () => {
  const { store, call } = fixture();
  try {
    const { value } = store.repos.accessTokens.createToken({
      name: "desk",
      scope: "act",
    });
    const home = store.repos.factories.defaultFactory();
    const asked = await call(value, "ask_foreman", {
      factory: home.slug,
      message: "What is blocked?",
      wait: 0,
    });
    assert.equal(asked?.isError, undefined, asked?.content?.[0]?.text);
    const id = asked?.structuredContent?.conversation as number;
    const [first] = store.repos.conversations.messages(id);
    assert.equal(first?.body, "What is blocked?");
    assert.deepEqual(JSON.parse(first?.meta ?? "{}"), { via: "desk" });
    const again = await call(value, "ask_foreman", {
      conversation: id,
      message: "And harbor?",
      wait: 0,
    });
    assert.equal(again?.isError, undefined, again?.content?.[0]?.text);
    const third = await call(value, "ask_foreman", {
      conversation: id,
      message: "One more",
      wait: 0,
    });
    assert.equal(third?.isError, true);
    assert.match(third?.content?.[0]?.text ?? "", /2 asks a minute/);
  } finally {
    store.close();
  }
});

test("retry, stop and cancel say Policy's reason, and cancel records who cancelled", async () => {
  const { store, call } = fixture();
  try {
    const { value } = store.repos.accessTokens.createToken({
      name: "cli",
      scope: "act",
    });
    const item = store.createItem({
      title: "Fix footer",
      request: "r",
      source: "manual",
    });
    const retry = await call(value, "retry", { id: item.id });
    assert.equal(retry?.isError, true);
    const stop = await call(value, "stop", { id: item.id });
    assert.match(stop?.content?.[0]?.text ?? "", /Nothing runs/);
    const cancel = await call(value, "cancel_work_item", { id: item.id });
    assert.equal(cancel?.isError, undefined, cancel?.content?.[0]?.text);
    assert.equal(store.item(item.id)?.stage, "cancelled");
    assert.ok(
      store
        .messages(item.id)
        .some((m) => m.body === "Cancelled." && m.meta === '{"via":"cli"}'),
    );
    const closed = await call(value, "cancel_work_item", { id: item.id });
    assert.match(closed?.content?.[0]?.text ?? "", /closed/);
  } finally {
    store.close();
  }
});

// ---------- slice 3: Settings → Access ----------

test("status counts live tokens and the last call; access tokens name the /mcp URL", async () => {
  const { store, get, call } = fixture();
  try {
    const status = async () =>
      (
        (await (await get("/api/status", OPERATOR)).json()) as {
          mcp: { tokens: number; lastCallAt: string | null } | null;
        }
      ).mcp;
    assert.equal(await status(), null);
    const { value } = store.repos.accessTokens.createToken({
      name: "Codex",
      scope: "read",
    });
    const gone = store.repos.accessTokens.createToken({
      name: "Old",
      scope: "read",
    });
    store.repos.accessTokens.revokeToken(gone.token.id);
    assert.deepEqual(await status(), { tokens: 1, lastCallAt: null });
    await call(value, "inbox");
    assert.ok((await status())?.lastCallAt);
    const listed = (await (
      await get("/api/access-tokens", OPERATOR)
    ).json()) as {
      mcpUrl: string | null;
    };
    assert.equal(listed.mcpUrl, null);
  } finally {
    store.close();
  }
});
