import assert from "node:assert/strict";
import { test } from "node:test";

import type { Definition } from "../definition/load.ts";
import {
  findRepository,
  planRepositories,
  repositorySetup,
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
    { owner: "acme", name: "app", slug: "acme/app", folder: "app" },
    { owner: "acme", name: "api", slug: "acme/api", folder: "api" },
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
  const item = { id: 12, title: "Fix the Login page!" };
  assert.equal(workBranch(item), "nakara/12-fix-the-login-page");
  assert.equal(workBranch(item, 2), "nakara/12-fix-the-login-page-a2");
});
