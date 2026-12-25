import assert from "node:assert/strict";
import { test } from "node:test";

import {
  branchFormatProblem,
  branchName,
  DEFAULT_BRANCH_NAME,
  inputsOf,
  needsInput,
  settleBranch,
  validBaseBranch,
} from "./branch-name.ts";

const item = { id: 12, title: "Fix the Login page!" };
const FORMAT = "{type:feat|fix}/{ticket}-{title}";

test("a format is refused when it cannot name a git branch of its own per Work Item", () => {
  for (const ok of [DEFAULT_BRANCH_NAME, FORMAT, "work/{id}", "{title}"])
    assert.equal(branchFormatProblem(ok), null, ok);
  for (const [bad, why] of [
    ["feature/x", /needs \{id\} or \{title\}/],
    ["a b/{id}", /characters/],
    ["{id", /characters/],
    ["{Ticket}-{id}", /lowercase name/],
    ["{id}-{id}", /named twice/],
    ["{id:1|2}", /takes no choices/],
    ["{type:}/{id}", /needs choices/],
    ["{type:a/b}/{id}", /needs choices/],
    ["/{id}", /valid git branch/],
    ["a//{id}", /valid git branch/],
    ["a..b/{id}", /valid git branch/],
    ["-{id}", /valid git branch/],
    ["{id}.lock", /valid git branch/],
    ["{type:ok|.x}/{id}", /valid git branch/],
  ] as const)
    assert.match(branchFormatProblem(bad) ?? "", why, bad);
});

test("a base branch is a plain branch name", () => {
  for (const ok of ["develop", "release/2.x"]) assert.ok(validBaseBranch(ok));
  for (const bad of ["", "-x", "a b", "a..b", "a/", "$(x)", "x.lock"])
    assert.ok(!validBaseBranch(bad), bad);
});

test("Nakara fills in the id and title; the rest is named for the Foreman", () => {
  assert.ok(!needsInput(DEFAULT_BRANCH_NAME));
  assert.equal(
    branchName(DEFAULT_BRANCH_NAME, item),
    "nakara/12-fix-the-login-page",
  );
  assert.ok(needsInput(FORMAT));
  assert.equal(
    inputsOf(FORMAT),
    "`type` (one of feat, fix) and `ticket` (exactly as the requester wrote it)",
  );
});

test("a value must be one a human wrote, as a whole word", () => {
  const name = (values: Record<string, string>, said = "Do ABC-123 please") =>
    branchName(FORMAT, item, values, said);
  assert.equal(
    name({ type: "fix", ticket: "ABC-123" }),
    "fix/ABC-123-fix-the-login-page",
  );
  assert.throws(() => name({ ticket: "ABC-123" }), /`type`: one of feat, fix/);
  assert.throws(() => name({ type: "docs", ticket: "ABC-123" }), /one of/);
  assert.throws(() => name({ type: "fix" }), /ask_human for it/);
  assert.throws(() => name({ type: "fix", ticket: "ABC-9" }), /not in the req/);
  assert.throws(() => name({ type: "fix", ticket: "ABC-12" }), /not in the/);
  assert.throws(() => name({ type: "fix", ticket: "a b" }, "a b"), /cannot be/);
});

test("the repository is asked for when there are several, and its format applies", () => {
  const rules = {
    item,
    repositories: [
      { slug: "acme/app", format: FORMAT },
      { slug: "acme/api", format: DEFAULT_BRANCH_NAME },
    ],
    said: "",
  };
  assert.throws(() => settleBranch(rules, {}), /one of acme\/app, acme\/api/);
  assert.throws(
    () => settleBranch(rules, { repository: "acme/x" }),
    /not one this work item can use/,
  );
  assert.deepEqual(settleBranch(rules, { repository: "Acme/API" }), {
    repo: "acme/api",
    branch: "nakara/12-fix-the-login-page",
  });
});
