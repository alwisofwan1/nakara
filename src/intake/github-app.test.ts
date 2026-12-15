import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

import { GithubApp, GithubAppTokens } from "./github-app.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

/** A fake api.github.com: the App's installations and their tokens. */
function github() {
  const requests: { method: string; url: string; auth: string }[] = [];
  let issued = 0;
  let failInstallations = false;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    requests.push({ method, url, auth });
    if (url === "https://api.github.com/app/installations?per_page=100") {
      if (failInstallations)
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      return Response.json([
        { id: 11, account: { login: "Acme" }, repository_selection: "all" },
        {
          id: 22,
          account: { login: "alwisofwan1" },
          repository_selection: "selected",
        },
      ]);
    }
    if (url === "https://api.github.com/installation/repositories?per_page=100")
      return Response.json({
        repositories: [{ full_name: "alwisofwan1/nakara" }],
      });
    const token = /\/app\/installations\/(\d+)\/access_tokens$/.exec(url);
    if (token && method === "POST") {
      issued += 1;
      return Response.json(
        {
          token: `ghs_${token[1]}_${issued}`,
          expires_at: "2026-12-14T10:00:00Z",
        },
        { status: 201 },
      );
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  };
  return {
    fetch,
    requests,
    failInstallations: (fail: boolean) => {
      failInstallations = fail;
    },
  };
}

const decode = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

test("the App signs in with an RS256 JWT its public key verifies, issued by its id (#187)", () => {
  const now = Date.parse("2026-12-14T09:00:00Z");
  const tokens = new GithubAppTokens(
    { id: 4242, pem: PEM },
    github().fetch,
    () => now,
  );
  const jwt = tokens.jwt();
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(decode(header ?? ""), { alg: "RS256", typ: "JWT" });
  // Back-dated a minute for clock drift; GitHub allows at most ten minutes.
  assert.deepEqual(decode(payload ?? ""), {
    iss: "4242",
    iat: now / 1000 - 60,
    exp: now / 1000 + 9 * 60,
  });
  const verify = createVerify("RSA-SHA256");
  verify.update(`${header}.${payload}`);
  assert.ok(
    verify.verify(publicKey, Buffer.from(signature ?? "", "base64url")),
  );
});

test("an owner's installation token is kept until five minutes before it expires (#187)", async () => {
  let now = Date.parse("2026-12-14T09:00:00Z");
  const gh = github();
  const tokens = new GithubAppTokens(
    { id: 4242, pem: PEM },
    gh.fetch,
    () => now,
  );
  // Owners match whatever their case.
  assert.equal(await tokens.tokenFor("acme"), "ghs_11_1");
  assert.match(gh.requests[0]?.auth ?? "", /^Bearer eyJ/);
  assert.equal(await tokens.tokenFor("Acme"), "ghs_11_1");
  now = Date.parse("2026-12-14T09:54:00Z");
  assert.equal(await tokens.tokenFor("acme"), "ghs_11_1");
  now = Date.parse("2026-12-14T09:56:00Z");
  assert.equal(await tokens.tokenFor("acme"), "ghs_11_2");
  assert.equal(gh.requests.filter((r) => r.method === "POST").length, 2);
});

test("an owner the App is not installed on has no token, and nothing is issued (#187)", async () => {
  const gh = github();
  const tokens = new GithubAppTokens({ id: 4242, pem: PEM }, gh.fetch, () =>
    Date.parse("2026-12-14T09:00:00Z"),
  );
  assert.equal(await tokens.tokenFor("someone-else"), null);
  assert.equal(gh.requests.filter((r) => r.method === "POST").length, 0);
});

test("an installation on selected repositories gives a token only for those (#187)", async () => {
  const gh = github();
  const tokens = new GithubAppTokens({ id: 4242, pem: PEM }, gh.fetch, () =>
    Date.parse("2026-12-14T09:00:00Z"),
  );
  assert.match(
    (await tokens.tokenForRepo("alwisofwan1/nakara")) ?? "",
    /^ghs_22_/,
  );
  assert.equal(await tokens.tokenForRepo("alwisofwan1/foundry-sandbox"), null);
  // An installation on all repositories covers any of its owner's.
  assert.match((await tokens.tokenForRepo("acme/anything")) ?? "", /^ghs_11_/);
  // The selected list is read once, with the installation's own token.
  const listed = gh.requests.filter((r) =>
    r.url.includes("/installation/repositories"),
  );
  assert.equal(listed.length, 1);
  assert.match(listed[0]?.auth ?? "", /^token ghs_22_/);
});

test("a failed read of the installations is not asked again for five minutes (#187)", async () => {
  let now = Date.parse("2026-12-14T09:00:00Z");
  const gh = github();
  gh.failInstallations(true);
  const tokens = new GithubAppTokens(
    { id: 4242, pem: PEM },
    gh.fetch,
    () => now,
  );
  await assert.rejects(tokens.tokenForRepo("acme/widgets"), /401/);
  await assert.rejects(tokens.tokenForRepo("acme/gadgets"), /401/);
  assert.equal(gh.requests.length, 1);
  gh.failInstallations(false);
  now += 5 * 60_000 + 1;
  assert.match((await tokens.tokenForRepo("acme/widgets")) ?? "", /^ghs_11_/);
});

test("a credentials file that cannot be read is no App, and says why (#187)", async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "nakara-app-bad-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "github-app.json"), "{ not json", { mode: 0o600 });
  const app = new GithubApp(dir);
  assert.equal(app.credentials(), null);
  assert.match(app.problem() ?? "", /github-app\.json/);
  assert.equal(await app.tokenForRepo("acme/widgets"), null);
});
