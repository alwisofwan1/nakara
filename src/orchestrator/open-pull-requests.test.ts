import assert from "node:assert/strict";
import { test } from "node:test";

import { OpenPullRequests } from "./open-pull-requests.ts";

/** Two open PRs as `gh pr list --json` gives them. */
const WIDGETS = [
  {
    number: 12,
    title: "Fix the login redirect",
    url: "https://github.com/acme/widgets/pull/12",
    author: { login: "nakara-bot" },
    isDraft: false,
    reviewDecision: "REVIEW_REQUIRED",
    reviewRequests: [{ login: "operator" }, { name: "core" }],
    statusCheckRollup: [
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { state: "SUCCESS" },
    ],
    updatedAt: "2026-12-14T08:00:00Z",
  },
  {
    number: 9,
    title: "Bump vite",
    url: "https://github.com/acme/widgets/pull/9",
    author: { login: "dependabot" },
    isDraft: true,
    reviewDecision: "",
    reviewRequests: [],
    statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }],
    updatedAt: "2026-12-13T08:00:00Z",
  },
];

test("open pull requests of each repository read as a summary the Foreman can answer from", async () => {
  const reader = new OpenPullRequests(async (repo) =>
    repo === "acme/widgets" ? WIDGETS : [],
  );
  const { pullRequests, errors } = await reader.read([
    "acme/widgets",
    "acme/gadgets",
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(pullRequests, [
    {
      repo: "acme/widgets",
      number: 12,
      title: "Fix the login redirect",
      url: "https://github.com/acme/widgets/pull/12",
      author: "nakara-bot",
      draft: false,
      checks: "passing",
      reviewDecision: "REVIEW_REQUIRED",
      reviewRequested: ["operator", "core"],
      updatedAt: "2026-12-14T08:00:00Z",
    },
    {
      repo: "acme/widgets",
      number: 9,
      title: "Bump vite",
      url: "https://github.com/acme/widgets/pull/9",
      author: "dependabot",
      draft: true,
      checks: "failing",
      reviewDecision: null,
      reviewRequested: [],
      updatedAt: "2026-12-13T08:00:00Z",
    },
  ]);
});

test("a repository that cannot be read is named with its error, and the others still answer", async () => {
  const reader = new OpenPullRequests(async (repo) => {
    if (repo === "acme/gone") throw new Error("HTTP 404: Not Found");
    return WIDGETS.slice(0, 1);
  });
  const { pullRequests, errors } = await reader.read([
    "acme/gone",
    "acme/widgets",
  ]);
  assert.deepEqual(
    pullRequests.map((pr) => pr.url),
    ["https://github.com/acme/widgets/pull/12"],
  );
  assert.deepEqual(errors, [
    { repo: "acme/gone", error: "HTTP 404: Not Found" },
  ]);
});

test("a read within a minute of the last one answers without asking GitHub again", async () => {
  let calls = 0;
  let now = 0;
  const reader = new OpenPullRequests(
    async () => {
      calls += 1;
      return WIDGETS.slice(0, 1);
    },
    () => now,
  );
  await reader.read(["acme/widgets"]);
  now = 59_000;
  const cached = await reader.read(["acme/widgets"]);
  assert.equal(calls, 1);
  assert.equal(cached.pullRequests.length, 1);
  now = 61_000;
  await reader.read(["acme/widgets"]);
  assert.equal(calls, 2);
});
