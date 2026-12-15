import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { Factory } from "../orchestrator/factory.ts";
import { GithubApp } from "./github-app.ts";
import { GithubPoller } from "./github.ts";

const PR1 = "https://github.com/o/r/pull/1";
const PR2 = "https://github.com/o/r/pull/2";

/** An open PR as `gh pr list --json` gives it. */
const listed = (url: string, updatedAt: string, checks = "SUCCESS") => ({
  number: Number(url.split("/").pop()),
  title: `PR ${url.split("/").pop()}`,
  url,
  author: { login: "nakara-bot" },
  isDraft: false,
  reviewDecision: "",
  reviewRequests: [],
  statusCheckRollup: [{ status: "COMPLETED", conclusion: checks }],
  updatedAt,
});

interface Github {
  /** Each repository's open PRs; a repository missing here fails to list. */
  open: Record<string, unknown[]>;
  /** What `gh pr view --json state` says of a PR. */
  state?: Record<string, string>;
  /** What `gh api rate_limit` answers; absent: it fails. */
  rateLimit?: unknown;
  /** What it answers for the GitHub App's token; absent: as rateLimit. */
  appRateLimit?: unknown;
  /** Repositories whose list the App's token is refused. */
  appRefused?: string[];
}

/**
 * The real poller against a fake gh that serves `github.json` and logs each
 * call, so a test counts what one poll costs.
 */
async function sweep(
  t: { after: (fn: () => unknown) => void },
  githubApp?: GithubApp,
) {
  const dir = await mkdtemp(join(tmpdir(), "nakara-sweep-"));
  const oldPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = oldPath;
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, "github.json");
  const log = join(dir, "calls.log");
  await writeFile(log, "");
  await writeFile(
    join(dir, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + " ::" + (process.env.GH_TOKEN || "") + "\\n");
const gh = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, "utf8"));
const fail = (m) => { process.stderr.write(m); process.exit(1); };
const app = process.env.GH_TOKEN === "ghs_app";
if (args[0] === "pr" && args[1] === "list") {
  const repo = args[args.indexOf("-R") + 1];
  if (app && (gh.appRefused || []).includes(repo))
    fail("GraphQL: Could not resolve to a Repository with the name '" + repo + "'.");
  if (!gh.open[repo]) fail("HTTP 404: Not Found");
  console.log(JSON.stringify(gh.open[repo]));
} else if (args[0] === "pr" && args[1] === "view") {
  const state = (gh.state || {})[args[2]];
  if (!state) fail("no such PR");
  console.log(JSON.stringify({ state }));
} else if (args[0] === "pr" && args[1] === "checks") {
  console.log("[]");
} else if (args[0] === "api" && args[1] === "rate_limit") {
  const quota = app && gh.appRateLimit ? gh.appRateLimit : gh.rateLimit;
  if (!quota) fail("HTTP 500");
  console.log(JSON.stringify(quota));
} else if (args[0] === "api") {
  // Reviews and comments: none.
} else console.log("[]");
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${dir}:${oldPath}`;
  const github = (state: Github) => writeFile(file, JSON.stringify(state));

  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const factory = new Factory(
    store,
    loadConfig({ NAKARA_GITHUB_MIRROR: "false" }),
  );
  factory.pump = async () => {};
  const item = (url: string) => {
    const created = store.createItem({
      title: url,
      request: "Ship",
      source: "manual",
    });
    store.updateItem(created.id, { pr_url: url });
    return created;
  };
  let now = Date.parse("2026-12-14T09:00:00Z");
  const poller = new GithubPoller(factory, undefined, {
    now: () => now,
    ...(githubApp && { githubApp }),
  });
  let lastLines: string[] = [];
  /** The GH_TOKEN each gh call of the last calls() ran with, by its first words. */
  const tokens = () =>
    lastLines.map((l) => {
      const [call, token] = l.split(" ::");
      return [call?.split(" ").slice(0, 4).join(" "), token];
    });
  /** The gh calls since the last read, by kind. */
  const calls = async () => {
    const lines = (await readFile(log, "utf8")).split("\n").filter(Boolean);
    await writeFile(log, "");
    lastLines = lines;
    const count = (prefix: string) =>
      lines.filter((l) => l.startsWith(prefix)).length;
    return {
      list: count("pr list"),
      state: count("pr view"),
      // Reviews, inline comments and comments: three per read.
      feedback: count("api --paginate") / 3,
    };
  };
  return {
    store,
    item,
    github,
    calls,
    tokens,
    poll: () => poller.poll(),
    tick: (ms: number) => {
      now += ms;
    },
  };
}

test("one list per repository answers for every open PR, and an unchanged PR is not read again (#178)", async (t) => {
  const s = await sweep(t);
  s.item(PR1);
  s.item(PR2);
  await s.github({
    open: { "o/r": [listed(PR1, "t1"), listed(PR2, "t1")] },
  });
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 2 });
  // The read model the Foreman and the UI read.
  const model = JSON.parse(s.store.getKv("github:openPrs:o/r") ?? "{}");
  assert.deepEqual(
    model.pullRequests.map((p: { url: string }) => p.url),
    [PR1, PR2],
  );
  s.tick(60_000);
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 0 });
});

test("a PR updated since the last poll has its feedback read again, and only that one (#178)", async (t) => {
  const s = await sweep(t);
  s.item(PR1);
  s.item(PR2);
  await s.github({ open: { "o/r": [listed(PR1, "t1"), listed(PR2, "t1")] } });
  await s.poll();
  await s.calls();
  await s.github({ open: { "o/r": [listed(PR1, "t2"), listed(PR2, "t1")] } });
  s.tick(60_000);
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
});

test("a tracked PR gone from the open list is read for its state, and its merge becomes an event (#178)", async (t) => {
  const s = await sweep(t);
  const merged = s.item(PR1);
  s.item(PR2);
  await s.github({
    open: { "o/r": [listed(PR2, "t1")] },
    state: { [PR1]: "MERGED" },
  });
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 1, feedback: 1 });
  assert.equal(s.store.item(merged.id)?.pr_merged, 1);
});

test("every 15 minutes the poll reads every open PR's feedback, changed or not (#178)", async (t) => {
  const s = await sweep(t);
  s.item(PR1);
  await s.github({ open: { "o/r": [listed(PR1, "t1")] } });
  await s.poll();
  await s.calls();
  s.tick(14 * 60_000);
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 0 });
  s.tick(60_000);
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
});

test("a repository whose list fails keeps its last read, says why, and its PRs are read one by one (#178)", async (t) => {
  const s = await sweep(t);
  const item = s.item(PR1);
  await s.github({ open: { "o/r": [listed(PR1, "t1")] } });
  await s.poll();
  await s.calls();
  await s.github({ open: {}, state: { [PR1]: "OPEN" } });
  s.tick(60_000);
  await s.poll();
  const poll = JSON.parse(s.store.getKv("github:lastPoll") ?? "{}");
  assert.match(poll.error, /o\/r: HTTP 404/);
  assert.deepEqual(await s.calls(), { list: 1, state: 1, feedback: 1 });
  const model = JSON.parse(s.store.getKv("github:openPrs:o/r") ?? "{}");
  assert.equal(model.error, "HTTP 404: Not Found");
  assert.deepEqual(
    model.pullRequests.map((p: { url: string }) => p.url),
    [PR1],
  );
  assert.equal(s.store.item(item.id)?.pr_merged, 0);
});

const quota = (core: number, graphql: number) => ({
  resources: {
    core: { limit: 5000, remaining: core, reset: 1_765_706_400 },
    graphql: { limit: 5000, remaining: graphql, reset: 1_765_706_400 },
  },
});

test("with less than a tenth of a GitHub quota left, the poll waits for its reset and says so (#178)", async (t) => {
  const s = await sweep(t);
  s.item(PR1);
  await s.github({
    open: { "o/r": [listed(PR1, "t1")] },
    rateLimit: quota(4000, 312),
  });
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 0, state: 0, feedback: 0 });
  const poll = JSON.parse(s.store.getKv("github:lastPoll") ?? "{}");
  // 1_765_706_400 is 2025-12-14T10:00:00Z.
  assert.equal(
    poll.error,
    "GitHub API quota low: graphql 312 of 5000 left. Polling waits until 10:00 UTC.",
  );
  assert.deepEqual(JSON.parse(s.store.getKv("github:quota") ?? "{}"), {
    core: { limit: 5000, remaining: 4000, reset: "2025-12-14T10:00:00.000Z" },
    graphql: { limit: 5000, remaining: 312, reset: "2025-12-14T10:00:00.000Z" },
  });
  await s.github({
    open: { "o/r": [listed(PR1, "t1")] },
    rateLimit: quota(4000, 4000),
  });
  s.tick(60_000);
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
});

test("a quota GitHub cannot report does not stop the poll (#178)", async (t) => {
  const s = await sweep(t);
  s.item(PR1);
  await s.github({ open: { "o/r": [listed(PR1, "t1")] } });
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
});

test("a list that reaches gh's limit is marked cut off, so nobody reads it as every open PR (#178)", async (t) => {
  const s = await sweep(t);
  const many = Array.from({ length: 100 }, (_, i) =>
    listed(`https://github.com/o/r/pull/${i + 1}`, "t1"),
  );
  s.item(PR1);
  await s.github({ open: { "o/r": many } });
  await s.poll();
  const model = JSON.parse(s.store.getKv("github:openPrs:o/r") ?? "{}");
  assert.equal(model.truncated, true);
  await s.github({ open: { "o/r": [listed(PR1, "t1")] } });
  s.tick(60_000);
  await s.poll();
  assert.equal(
    JSON.parse(s.store.getKv("github:openPrs:o/r") ?? "{}").truncated,
    false,
  );
});

test("a poll asked for while one runs waits for that one, and GitHub is read once (#178)", async (t) => {
  const s = await sweep(t);
  s.item(PR1);
  await s.github({ open: { "o/r": [listed(PR1, "t1")] } });
  const first = s.poll();
  // When the second resolves, the running poll has stamped its result.
  const polledWhenSecondEnds = await s
    .poll()
    .then(() => s.store.getKv("github:lastPoll"));
  await first;
  assert.ok(polledWhenSecondEnds);
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
});

/** Nakara's GitHub App, installed on all of owner o's repositories. */
async function appFor(
  t: { after: (fn: () => unknown) => void },
  installations: () => Response = () =>
    Response.json([{ id: 7, account: { login: "o" } }]),
) {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-sweep-app-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { generateKeyPairSync } = await import("node:crypto");
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs1", format: "pem" })
    .toString();
  await writeFile(
    join(dataDir, "github-app.json"),
    JSON.stringify({
      id: 1,
      slug: "n",
      name: "N",
      url: "u",
      pem,
      webhookSecret: "",
    }),
    { mode: 0o600 },
  );
  return new GithubApp(dataDir, async (input) =>
    String(input).endsWith("/app/installations?per_page=100")
      ? installations()
      : Response.json(
          { token: "ghs_app", expires_at: "2099-01-01T00:00:00Z" },
          { status: 201 },
        ),
  );
}

test("with Nakara's GitHub App installed on a repository's owner, the poll reads it with the App's token; other repositories as before (#187)", async (t) => {
  const s = await sweep(t, await appFor(t));
  s.item(PR1);
  s.item("https://github.com/x/y/pull/3");
  await s.github({
    open: { "o/r": [listed(PR1, "t1")], "x/y": [] },
    state: { "https://github.com/x/y/pull/3": "MERGED" },
    rateLimit: quota(4000, 4000),
  });
  await s.poll();
  await s.calls();
  const byCall = s.tokens();
  const tokenOf = (call: string) =>
    byCall.find(([c]) => c?.startsWith(call))?.[1];
  assert.equal(tokenOf("pr list -R o/r"), "ghs_app");
  // Both quotas: gh's own login's and the App's.
  assert.deepEqual(
    byCall
      .filter(([c]) => c?.startsWith("api rate_limit"))
      .map(([, tk]) => tk === "ghs_app"),
    [false, true],
  );
  assert.notEqual(tokenOf("pr list -R x/y"), "ghs_app");
});

test("a read the App's token is refused is read again with the old token, and the poll does not fail (#187)", async (t) => {
  const s = await sweep(t, await appFor(t));
  s.item(PR1);
  await s.github({
    open: { "o/r": [listed(PR1, "t1")] },
    appRefused: ["o/r"],
  });
  await s.poll();
  await s.calls();
  assert.deepEqual(
    s
      .tokens()
      .filter(([c]) => c?.startsWith("pr list"))
      .map(([, tk]) => tk === "ghs_app"),
    [true, false],
  );
  assert.equal(
    JSON.parse(s.store.getKv("github:lastPoll") ?? "{}").error,
    null,
  );
});

test("with the App's quota low the poll reads with the old token; with both low it waits (#187)", async (t) => {
  const s = await sweep(t, await appFor(t));
  s.item(PR1);
  await s.github({
    open: { "o/r": [listed(PR1, "t1")] },
    rateLimit: quota(4000, 4000),
    appRateLimit: quota(4000, 100),
  });
  await s.poll();
  await s.calls();
  assert.equal(
    s.tokens().find(([c]) => c?.startsWith("pr list"))?.[1] === "ghs_app",
    false,
  );
  assert.equal(
    JSON.parse(s.store.getKv("github:lastPoll") ?? "{}").error,
    null,
  );
  // Both quotas kept, the App's beside gh's own.
  assert.equal(
    JSON.parse(s.store.getKv("github:quota") ?? "{}").app.graphql.remaining,
    100,
  );
  await s.github({
    open: { "o/r": [listed(PR1, "t1")] },
    rateLimit: quota(4000, 200),
    appRateLimit: quota(4000, 100),
  });
  s.tick(60_000);
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 0, state: 0, feedback: 0 });
  assert.match(
    JSON.parse(s.store.getKv("github:lastPoll") ?? "{}").error,
    /quota low/,
  );
});

test("with gh's own quota low but the App's not, the poll goes on with the App (#187)", async (t) => {
  const s = await sweep(t, await appFor(t));
  s.item(PR1);
  await s.github({
    open: { "o/r": [listed(PR1, "t1")] },
    rateLimit: quota(4000, 100),
    appRateLimit: quota(4000, 4000),
  });
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
});

test("an App GitHub no longer accepts shows in the poll's error, and the poll reads with the old token (#187)", async (t) => {
  const s = await sweep(
    t,
    await appFor(t, () =>
      Response.json({ message: "Integration not found" }, { status: 404 }),
    ),
  );
  s.item(PR1);
  await s.github({ open: { "o/r": [listed(PR1, "t1")] } });
  await s.poll();
  assert.deepEqual(await s.calls(), { list: 1, state: 0, feedback: 1 });
  assert.match(
    JSON.parse(s.store.getKv("github:lastPoll") ?? "{}").error,
    /GitHub App: .*404/,
  );
});
