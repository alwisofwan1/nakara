import assert from "node:assert/strict";
import { test } from "node:test";

import type { Definition } from "../definition/load.ts";
import {
  branchRules,
  findRepository,
  itemRules,
  newPlan,
  planRepositories,
  repositorySetup,
  requiredBase,
  workBranch,
} from "./repository-plan.ts";

const definition = (runner?: string) =>
  ({
    factory: {
      repositories: [
        { owner: "acme", name: "app" },
        { owner: "acme", name: "later", deferred: true },
        { owner: "acme", name: "api" },
      ],
      agentDefaults: { runner },
    },
    runners: new Map([["docker", { setupCommands: ["npm ci"] }]]),
  }) as unknown as Definition;

test("a run gets every repository but the deferred, each in a folder of its name", () => {
  assert.deepEqual(planRepositories(definition()), [
    {
      owner: "acme",
      name: "app",
      slug: "acme/app",
      folder: "app",
      baseBranch: null,
    },
    {
      owner: "acme",
      name: "api",
      slug: "acme/api",
      folder: "api",
      baseBranch: null,
    },
  ]);
});

test("a Work Item that names a repository gets only that one, and never a deferred one", () => {
  const slugs = (only: string) =>
    planRepositories(definition(), only).map((r) => r.slug);
  assert.deepEqual(slugs("acme/api"), ["acme/api"]);
  assert.deepEqual(slugs("acme/later"), []);
  assert.deepEqual(slugs("acme/gone"), []);
});

test("a repository is found without regard to case", () => {
  assert.equal(
    findRepository(definition(), { owner: "Acme", name: "API" })?.name,
    "api",
  );
  assert.equal(
    findRepository(definition(), { owner: "other", name: "api" }),
    undefined,
  );
});

test("setup comes from the factory-wide default runner; without one there is none", () => {
  assert.deepEqual(repositorySetup(definition("docker")).commands, ["npm ci"]);
  assert.deepEqual(repositorySetup(definition()).commands, []);
  assert.deepEqual(repositorySetup(definition("gone")).commands, []);
});

test("the work goes on a branch named by the item, and each attempt on its own", () => {
  const item = { id: 12, title: "Fix the Login page!", repository_plan: null };
  assert.equal(workBranch(item), "nakara/12-fix-the-login-page");
  assert.equal(workBranch(item, 2), "nakara/12-fix-the-login-page-a2");
});

const ruled = () => {
  const def = definition();
  Object.assign(def.factory.repositories[0] ?? {}, {
    baseBranch: "develop",
    branchName: "{type:feat|fix}/{ticket}-{title}",
  });
  return def;
};
const started = (def: Definition, repo: string | null) => ({
  id: 12,
  title: "Login",
  request: "For ABC-1",
  repo,
  repository_plan: JSON.stringify(newPlan(def, { repo })),
});

test("a Work Item keeps the rules it started with", () => {
  const item = started(ruled(), null);
  const later = definition();
  assert.deepEqual(
    planRepositories(later, null, itemRules(item, later)).map(
      (r) => r.baseBranch,
    ),
    ["develop", null],
  );
  assert.equal(requiredBase(item, "Acme/App"), "develop");
  assert.equal(requiredBase(item, "acme/api"), null);
  // One from before plans follows no rules, whatever the factory has now.
  const old = { repository_plan: null };
  assert.deepEqual(itemRules(old, ruled()), []);
  assert.equal(requiredBase(old, "acme/app"), null);
});

test("the branch waits for the Foreman only where the rules need it", () => {
  assert.equal(branchRules(started(definition(), null), []), null);
  assert.equal(branchRules(started(ruled(), "acme/api"), []), null);
  const item = started(ruled(), "acme/app");
  assert.equal(workBranch(item), null);
  const rules = branchRules(item, ["and ABC-2"]);
  assert.deepEqual(
    rules?.repositories.map((r) => r.slug),
    ["acme/app"],
  );
  assert.match(rules?.said ?? "", /ABC-1\nand ABC-2/);
  const plan = JSON.parse(item.repository_plan);
  plan.work = { repo: "acme/app", branch: "fix/ABC-1-login" };
  item.repository_plan = JSON.stringify(plan);
  assert.equal(branchRules(item, []), null);
  assert.equal(workBranch(item), "fix/ABC-1-login");
  assert.equal(workBranch(item, 2), "fix/ABC-1-login-a2");
});
