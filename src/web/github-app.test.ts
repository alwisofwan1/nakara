import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { GithubApp } from "../intake/github-app.ts";
import { GithubPoller } from "../intake/github.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { createApp } from "./server.ts";

const bindings = {
  incoming: { socket: { remoteAddress: "127.0.0.1" } },
} as HttpBindings;
const HOST = "localhost:7788";
const headers = { host: HOST, authorization: "Bearer test" };

const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs1", format: "pem" })
  .toString();

/** Nakara with a fake api.github.com that converts one manifest code. */
async function fixture(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-github-app-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests: string[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push(`${init?.method ?? "GET"} ${url}`);
    if (url === "https://api.github.com/app-manifests/abc/conversions")
      return Response.json(
        {
          id: 4242,
          slug: "nakara-acme",
          name: "Nakara (acme)",
          html_url: "https://github.com/apps/nakara-acme",
          pem: PEM,
          webhook_secret: "whsec",
          client_id: "Iv1.x",
          client_secret: "shh",
        },
        { status: 201 },
      );
    if (url === "https://api.github.com/app/installations?per_page=100")
      return Response.json([
        {
          id: 11,
          account: { login: "acme" },
          repository_selection: "selected",
        },
      ]);
    if (url === "https://api.github.com/app/installations/11/access_tokens")
      return Response.json(
        { token: "ghs_11", expires_at: "2099-01-01T00:00:00Z" },
        { status: 201 },
      );
    if (url === "https://api.github.com/installation/repositories?per_page=100")
      return Response.json({ repositories: [{ full_name: "acme/widgets" }] });
    return Response.json({ message: "Not Found" }, { status: 404 });
  };
  const config = loadConfig({
    NAKARA_DATA_DIR: dataDir,
    NAKARA_GITHUB_MIRROR: "false",
  });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const registry = new FactoryRegistry(store, config);
  assert.ok((await registry.default.reloadDefinition()).ok);
  const def = registry.default.definition;
  assert.ok(def);
  def.factory.repositories = [
    { owner: "acme", name: "widgets" },
    { owner: "acme", name: "gadgets" },
    { owner: "other", name: "tools" },
  ] as typeof def.factory.repositories;
  const githubApp = new GithubApp(dataDir, fetch);
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    "test",
    undefined,
    undefined,
    null,
    githubApp,
  );
  const request = (path: string, init: RequestInit = {}) =>
    app.request(
      path,
      { ...init, headers: { ...headers, ...init.headers } },
      bindings,
    );
  return { dataDir, requests, request };
}

const manifestFor = async (
  request: (path: string, init?: RequestInit) => Promise<Response> | Response,
  body: Record<string, unknown> = {},
) => {
  const response = await request("/api/github-app/manifest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as {
    action: string;
    manifest: string;
    state: string;
  };
};

test("Create GitHub App posts a read-only manifest to GitHub, with a state for the way back (#187)", async (t) => {
  const { request } = await fixture(t);
  const personal = await manifestFor(request);
  assert.equal(
    personal.action,
    `https://github.com/settings/apps/new?state=${personal.state}`,
  );
  const manifest = JSON.parse(personal.manifest);
  assert.equal(manifest.redirect_url, `http://${HOST}/api/github-app/callback`);
  assert.equal(manifest.public, false);
  assert.deepEqual(manifest.default_permissions, {
    metadata: "read",
    contents: "read",
    issues: "read",
    pull_requests: "read",
    checks: "read",
    statuses: "read",
    actions: "read",
  });
  const org = await manifestFor(request, { organization: "acme" });
  assert.equal(
    org.action,
    `https://github.com/organizations/acme/settings/apps/new?state=${org.state}`,
  );
  assert.notEqual(org.state, personal.state);
});

test("GitHub's way back stores the App's credentials in a file only Nakara reads, and never shows its key (#187)", async (t) => {
  const { dataDir, request, requests } = await fixture(t);
  const { state } = await manifestFor(request);
  const back = await request(
    `/api/github-app/callback?code=abc&state=${state}`,
  );
  assert.equal(back.status, 302);
  assert.equal(back.headers.get("location"), "/setup?github-app=created");
  assert.ok(
    requests.includes(
      "POST https://api.github.com/app-manifests/abc/conversions",
    ),
  );
  const file = join(dataDir, "github-app.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.id, 4242);
  assert.equal(saved.pem, PEM);
  assert.equal(saved.webhookSecret, "whsec");

  const status = await request("/api/github-app");
  const text = await status.text();
  assert.doesNotMatch(text, /PRIVATE KEY|whsec|shh/);
  assert.deepEqual(JSON.parse(text), {
    app: {
      id: 4242,
      slug: "nakara-acme",
      name: "Nakara (acme)",
      url: "https://github.com/apps/nakara-acme",
    },
    installUrl: "https://github.com/apps/nakara-acme/installations/new",
    installations: ["acme"],
    // acme/gadgets is not among the installation's selected repositories,
    // and other/tools has none: the poll reads both with the old token.
    repositories: [
      { repo: "acme/widgets", covered: true },
      { repo: "acme/gadgets", covered: false },
      { repo: "other/tools", covered: false },
    ],
    error: null,
  });
});

test("a way back with another state, or used twice, is refused and asks GitHub nothing (#187)", async (t) => {
  const { request, requests } = await fixture(t);
  const { state } = await manifestFor(request);
  const wrong = await request("/api/github-app/callback?code=abc&state=nope");
  assert.equal(wrong.status, 400);
  assert.equal(requests.filter((r) => r.includes("conversions")).length, 0);
  assert.equal(
    (await request(`/api/github-app/callback?code=abc&state=${state}`)).status,
    302,
  );
  assert.equal(
    (await request(`/api/github-app/callback?code=abc&state=${state}`)).status,
    400,
  );
});

test("without an App, its status says so (#187)", async (t) => {
  const { request } = await fixture(t);
  const status = (await (await request("/api/github-app")).json()) as {
    app: unknown;
    installations: unknown;
  };
  assert.equal(status.app, null);
  assert.deepEqual(status.installations, []);
});
