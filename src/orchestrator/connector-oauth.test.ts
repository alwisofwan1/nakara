import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Store } from "../db.ts";
import { fakeOAuth } from "../mcp/fixtures/fake-oauth-server.ts";
import { discover } from "../mcp/oauth.ts";
import { readSecrets, writeSecret } from "../secrets.ts";
import {
  finishSignIn,
  oauthBase,
  oauthDto,
  oauthRecord,
  refreshIfDue,
  secretBase,
  signOut,
  startSignIn,
} from "./connector-oauth.ts";

const REDIRECT = "http://127.0.0.1:7777/api/connectors/oauth/callback";

async function setup(t: import("node:test").TestContext) {
  const fake = await fakeOAuth();
  const dir = await mkdtemp(join(tmpdir(), "nakara-oauth-"));
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(async () => {
    await fake.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const secrets = join(dir, "secrets.env");
  await writeSecret(secrets, "OTHER_KEY", "keep-me");
  const server = {
    url: fake.mcpUrl,
    headers: { Authorization: "Bearer {{LINEAR_OAUTH_ACCESS}}" },
  };
  return { fake, store, secrets, server };
}

test("names: the base comes from the header's {{…_OAUTH_ACCESS}}, and from a Connector name", () => {
  assert.equal(
    oauthBase({
      url: "https://mcp.linear.app/mcp",
      headers: { Authorization: "Bearer {{LINEAR_OAUTH_ACCESS}}" },
    }),
    "LINEAR",
  );
  assert.equal(
    oauthBase({
      url: "https://x.dev",
      headers: { Authorization: "Bearer {{KEY}}" },
    }),
    null,
  );
  assert.equal(oauthBase({ command: "npx", env: {} }), null);
  assert.equal(secretBase("my-linear"), "MY_LINEAR");
  assert.equal(secretBase("9lives"), "C_9LIVES");
});

test("discovery follows the protected resource to its authorization server, and refuses plain http off loopback", async (t) => {
  const { fake } = await setup(t);
  const found = await discover(fake.mcpUrl);
  assert.equal(found.resource, fake.mcpUrl);
  assert.equal(found.server.tokenEndpoint, `${fake.origin}/token`);
  assert.equal(found.server.registrationEndpoint, `${fake.origin}/register`);
  assert.deepEqual(found.scopes, ["read", "write"]);
  await assert.rejects(
    discover("http://mcp.example.com/mcp"),
    /not an https URL/,
  );
});

test("sign-in registers once, uses PKCE and a one-time state, and lands the tokens in the secrets file by name (#243)", async (t) => {
  const { fake, store, secrets, server } = await setup(t);
  const url = await startSignIn(
    store,
    {
      factoryId: 1,
      name: "linear",
      server,
      redirectUri: REDIRECT,
      scope: "read",
    },
    { now: () => Date.parse("2026-12-25T10:00:00Z") },
  );
  const sent = new URL(url);
  assert.equal(sent.origin + sent.pathname, `${fake.origin}/authorize`);
  assert.equal(sent.searchParams.get("code_challenge_method"), "S256");
  assert.equal(sent.searchParams.get("client_id"), "client-1");
  assert.equal(sent.searchParams.get("resource"), fake.mcpUrl);
  assert.equal(sent.searchParams.get("scope"), "read");
  assert.equal(sent.searchParams.get("redirect_uri"), REDIRECT);

  const back = fake.approve(url);
  const done = await finishSignIn(store, secrets, back, {
    now: () => Date.parse("2026-12-25T10:00:00Z"),
  });
  assert.deepEqual(done, { factoryId: 1, name: "linear" });
  const stored = await readSecrets(secrets);
  assert.equal(stored.LINEAR_OAUTH_ACCESS, "access-1");
  assert.equal(stored.LINEAR_OAUTH_REFRESH, "refresh-1");
  assert.equal(stored.OTHER_KEY, "keep-me");
  assert.equal((await import("node:fs")).statSync(secrets).mode & 0o777, 0o600);
  const record = oauthRecord(store, 1, "linear");
  assert.equal(record?.expiresAt, "2026-12-25T11:00:00.000Z");
  // Nakara keeps no token outside the secrets file.
  assert.doesNotMatch(JSON.stringify(record), /access-1|refresh-1/);
  assert.deepEqual(oauthDto(record, stored), {
    signedIn: true,
    expiresAt: "2026-12-25T11:00:00.000Z",
    signedInAt: "2026-12-25T10:00:00.000Z",
    problem: null,
  });

  // The state is used up; a second sign-in reuses the registration.
  await assert.rejects(
    finishSignIn(store, secrets, back),
    /not one Nakara started/,
  );
  await startSignIn(store, {
    factoryId: 1,
    name: "linear",
    server,
    redirectUri: REDIRECT,
  });
  assert.equal(fake.posts.filter((p) => p.path === "/register").length, 1);
  // A wrong verifier is the vendor's to refuse: a forged state never gets that far.
  await assert.rejects(
    finishSignIn(store, secrets, { state: "made-up", code: back.code }),
    /not one Nakara started/,
  );
});

test("a token is refreshed only when it is due, the refresh token rotates, and a failed refresh says sign in again (#243)", async (t) => {
  const { fake, store, secrets, server } = await setup(t);
  let clock = Date.parse("2026-12-25T10:00:00Z");
  const now = () => clock;
  const url = await startSignIn(
    store,
    {
      factoryId: 1,
      name: "linear",
      server,
      redirectUri: REDIRECT,
    },
    { now },
  );
  await finishSignIn(store, secrets, fake.approve(url), { now });

  // Not due: nothing is posted.
  await refreshIfDue(store, secrets, 1, "linear", { now });
  assert.equal(
    fake.posts.filter((p) => p.body.grant_type === "refresh_token").length,
    0,
  );

  // Within two minutes of expiry: refreshed, and both secrets move on.
  clock = Date.parse("2026-12-25T10:59:00Z");
  await Promise.all([
    refreshIfDue(store, secrets, 1, "linear", { now }),
    refreshIfDue(store, secrets, 1, "linear", { now }),
  ]);
  const refreshes = fake.posts.filter(
    (p) => p.body.grant_type === "refresh_token",
  );
  assert.equal(refreshes.length, 1, "two turns at once refresh once");
  assert.equal(refreshes[0]?.body.refresh_token, "refresh-1");
  let stored = await readSecrets(secrets);
  assert.equal(stored.LINEAR_OAUTH_ACCESS, "access-2");
  assert.equal(stored.LINEAR_OAUTH_REFRESH, "refresh-2");
  assert.equal(
    oauthRecord(store, 1, "linear")?.expiresAt,
    "2026-12-25T11:59:00.000Z",
  );

  // The vendor refuses: the Connector must be signed in again.
  clock = Date.parse("2026-12-25T11:58:30Z");
  fake.options.failRefresh = true;
  await assert.rejects(
    refreshIfDue(store, secrets, 1, "linear", { now }),
    /Sign in to linear again: Refreshing the sign-in was refused \(HTTP 400\): The refresh token was revoked\./,
  );
  stored = await readSecrets(secrets);
  assert.match(
    oauthDto(oauthRecord(store, 1, "linear"), stored).problem ?? "",
    /revoked/,
  );
  // Until then every turn says so without calling the vendor.
  const before = fake.posts.length;
  await assert.rejects(
    refreshIfDue(store, secrets, 1, "linear", { now }),
    /Sign in to linear again/,
  );
  assert.equal(fake.posts.length, before);
  // Signing in again clears it.
  fake.options.failRefresh = false;
  const again = await startSignIn(
    store,
    {
      factoryId: 1,
      name: "linear",
      server,
      redirectUri: REDIRECT,
    },
    { now },
  );
  await finishSignIn(store, secrets, fake.approve(again), { now });
  assert.equal(oauthRecord(store, 1, "linear")?.problem, null);
  // A Connector never signed in with OAuth needs nothing.
  await refreshIfDue(store, secrets, 1, "sentry", { now });
});

test("sign-out revokes the tokens at the vendor and removes them from the secrets file (#243)", async (t) => {
  const { fake, store, secrets, server } = await setup(t);
  const url = await startSignIn(store, {
    factoryId: 1,
    name: "linear",
    server,
    redirectUri: REDIRECT,
  });
  await finishSignIn(store, secrets, fake.approve(url));
  assert.deepEqual(await signOut(store, secrets, 1, "linear"), {
    revoked: true,
  });
  assert.deepEqual(
    fake.posts
      .filter((p) => p.path === "/revoke")
      .map((p) => p.body.token_type_hint),
    ["refresh_token", "access_token"],
  );
  assert.equal(fake.live.size, 0);
  const text = await readFile(secrets, "utf8");
  assert.doesNotMatch(text, /OAUTH/);
  assert.match(text, /OTHER_KEY/);
  assert.equal(oauthRecord(store, 1, "linear"), null);
});

test("a server that does not let Nakara register says it needs a client id", async (t) => {
  const { fake, store, server } = await setup(t);
  fake.options.register = false;
  await assert.rejects(
    startSignIn(store, {
      factoryId: 1,
      name: "linear",
      server,
      redirectUri: REDIRECT,
    }),
    /does not let Nakara register itself, so it needs a client id/,
  );
});
