import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import {
  pollInterval,
  saveWebhooks,
  WEBHOOK_POLL_SECONDS,
} from "../db/instance-settings.ts";
import { GithubApp } from "../intake/github-app.ts";
import { GithubPoller } from "../intake/github.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { createApp } from "./server.ts";
import {
  LAST_DELIVERY,
  sweepDeliveries,
  WEBHOOK_MAX_BYTES,
} from "./webhooks.ts";

const SECRET = "webhook-secret";
const HOST = "localhost:7788";

/** The real app (no test token added), with an App whose webhook secret is SECRET. */
function fixture(t: TestContext, { secret = SECRET, basePath = "" } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "nakara-webhooks-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  writeFileSync(
    join(dataDir, "github-app.json"),
    JSON.stringify({
      id: 1,
      slug: "nakara-test",
      owner: "acme",
      htmlUrl: "https://github.com/apps/nakara-test",
      privateKey: "-",
      webhookSecret: secret,
    }),
    { mode: 0o600 },
  );
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const config = loadConfig({
    NAKARA_DATA_DIR: dataDir,
    NAKARA_GITHUB_MIRROR: "false",
    ...(basePath ? { NAKARA_BASE_PATH: basePath } : {}),
  });
  const registry = new FactoryRegistry(store, config);
  const poller = new GithubPoller(registry.default);
  const wakes: number[] = [];
  poller.wake = () => void wakes.push(Date.now());
  const app = createApp(
    registry,
    poller,
    config,
    "operator-token",
    undefined,
    undefined,
    null,
    new GithubApp(dataDir),
  );
  // GitHub, from the internet: no token, no cookie, not loopback.
  const deliver = (
    event: string,
    body: string | Uint8Array,
    {
      id = `d-${Math.random()}`,
      signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
      path = "/webhooks/github",
      host = HOST,
    }: { id?: string; signature?: string; path?: string; host?: string } = {},
  ) =>
    app.request(
      path,
      {
        method: "POST",
        body,
        headers: {
          host,
          "content-type": "application/json",
          "x-github-event": event,
          "x-github-delivery": id,
          "x-hub-signature-256": signature,
        },
      },
      {
        incoming: { socket: { remoteAddress: "140.82.115.1" } },
      } as HttpBindings,
    );
  return { store, deliver, wakes };
}

const PR = JSON.stringify({ action: "closed", number: 4 });

test("off by default the route does not exist, signed or not (#187)", async (t) => {
  const { deliver, wakes } = fixture(t);
  assert.equal((await deliver("pull_request", PR)).status, 404);
  assert.deepEqual(wakes, []);
});

test("on, a valid delivery wakes the poll and only once per delivery id; a wrong or missing signature is 401 (#187)", async (t) => {
  const { store, deliver, wakes } = fixture(t);
  saveWebhooks(store, true);
  assert.equal(
    (await deliver("pull_request", PR, { signature: "sha256=00" })).status,
    401,
  );
  assert.equal(
    (await deliver("pull_request", PR, { signature: "" })).status,
    401,
  );
  assert.equal(
    (
      await deliver("pull_request", PR, {
        signature: `sha256=${createHmac("sha256", "other").update(PR).digest("hex")}`,
      })
    ).status,
    401,
  );
  assert.equal(wakes.length, 0);

  assert.equal((await deliver("pull_request", PR, { id: "abc" })).status, 202);
  assert.equal(wakes.length, 1);
  assert.equal((await deliver("pull_request", PR, { id: "abc" })).status, 202);
  assert.equal(wakes.length, 1);
  assert.equal(
    JSON.parse(store.getKv(LAST_DELIVERY) ?? "{}").outcome,
    "repeated",
  );

  assert.equal((await deliver("ping", "{}")).status, 200);
  assert.equal((await deliver("star", "{}")).status, 202);
  assert.equal(wakes.length, 1);
  assert.equal(JSON.parse(store.getKv(LAST_DELIVERY) ?? "{}").event, "star");
});

test("the route answers under the base path, refuses an unknown Host, and a body over 25 MB (#187)", async (t) => {
  const { store, deliver, wakes } = fixture(t, { basePath: "/nakara" });
  saveWebhooks(store, true);
  assert.equal(
    (await deliver("issues", "{}", { path: "/nakara/webhooks/github" })).status,
    202,
  );
  assert.equal(wakes.length, 1);
  assert.equal(
    (await deliver("issues", "{}", { host: "evil.example" })).status,
    403,
  );
  const big = new Uint8Array(WEBHOOK_MAX_BYTES + 1);
  assert.equal((await deliver("issues", big)).status, 413);
});

test("without a webhook secret the route does not exist even when on", async (t) => {
  const { store, deliver } = fixture(t, { secret: "" });
  saveWebhooks(store, true);
  assert.equal((await deliver("pull_request", PR)).status, 404);
});

test("webhooks on make the poll only reconcile; deliveries are forgotten after a week", async (t) => {
  const { store, deliver } = fixture(t);
  assert.equal(pollInterval(store, 60), 60);
  saveWebhooks(store, true);
  assert.equal(pollInterval(store, 60), WEBHOOK_POLL_SECONDS);
  await deliver("pull_request", PR);
  assert.equal(sweepDeliveries(store), 0);
  assert.equal(sweepDeliveries(store, Date.now() + 8 * 24 * 60 * 60 * 1000), 1);
});

test("a wake polls once after the quiet period, however many came within it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_GITHUB_MIRROR: "false" }),
  );
  const poller = new GithubPoller(registry.default);
  let polls = 0;
  poller.poll = async () => void polls++;
  poller.wake();
  t.mock.timers.tick(4000);
  poller.wake();
  poller.wake();
  t.mock.timers.tick(4999);
  assert.equal(polls, 0);
  t.mock.timers.tick(1);
  assert.equal(polls, 1);
});

test("retime moves the poll to the pace the settings say, without polling (#187)", async (t) => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_GITHUB_MIRROR: "false" }),
  );
  const poller = new GithubPoller(registry.default, undefined, {
    interval: () => pollInterval(store, 60),
  });
  t.after(() => poller.stop());
  let polls = 0;
  poller.poll = async () => void polls++;
  poller.every(60);
  saveWebhooks(store, true);
  poller.retime();
  assert.equal(poller.intervalSeconds, WEBHOOK_POLL_SECONDS);
  saveWebhooks(store, false);
  poller.retime();
  assert.equal(poller.intervalSeconds, 60);
  assert.equal(polls, 0);
});
