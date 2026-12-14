import assert from "node:assert/strict";
import { test } from "node:test";

import { summarize } from "./open-pull-requests.ts";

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

test("a repository's open pull requests read as a summary the Foreman can answer from", () => {
  assert.deepEqual(summarize("acme/widgets", WIDGETS), [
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
