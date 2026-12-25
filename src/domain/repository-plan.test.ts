import assert from "node:assert/strict";
import { test } from "node:test";

import type { Definition } from "../definition/load.ts";
import {
  branchRules,
  conversationRules,
  currentPlan,
  findRepository,
  itemRules,
  placeOf,
  planRepositories,
  repositorySetup,
  requiredBase,
  workBranch,
  movedWork,
  workChange,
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
      inside: [],
      meta: false,
      baseBranch: null,
    },
    {
      owner: "acme",
      name: "api",
      slug: "acme/api",
      folder: "api",
      inside: [],
      meta: false,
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

test("setup comes from the repository, or the factory-wide default runner; without either there is none", () => {
  const app = { owner: "acme", name: "app" };
  const own = definition("docker");
  Object.assign(own.factory.repositories[0] ?? {}, { setup: ["uv sync"] });
  assert.deepEqual(repositorySetup(own, app).commands, ["uv sync"]);
  assert.deepEqual(repositorySetup(definition("docker"), app).commands, [
    "npm ci",
  ]);
  assert.deepEqual(repositorySetup(definition(), app).commands, []);
  assert.deepEqual(repositorySetup(definition("gone"), app).commands, []);
});

test("the work goes on a branch named by the item, and each attempt on its own", () => {
  const item = {
    id: 12,
    title: "Fix the Login page!",
    repo: null,
    repository_plan: null,
  };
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
  repository_plan: JSON.stringify(
    currentPlan({ repo, repository_plan: null, foreman_turns: 0 }, def),
  ),
});

test("a Work Item keeps the rules it started with", () => {
  const item = started(ruled(), null);
  const later = definition();
  assert.deepEqual(
    planRepositories(later, null, itemRules(item)).map((r) => r.baseBranch),
    ["develop", null],
  );
  assert.equal(requiredBase(item, "Acme/App"), "develop");
  assert.equal(requiredBase(item, "acme/api"), null);
  // One from before plans follows no rules, whatever the factory has now.
  const old = { repository_plan: null };
  assert.equal(
    currentPlan({ ...old, repo: null, foreman_turns: 3 }, ruled()),
    null,
  );
  assert.deepEqual(itemRules(old), []);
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

const meta = (...repositories: object[]) =>
  ({
    factory: {
      repositories: [
        { owner: "acme", name: "api" },
        { owner: "acme", name: "main", meta: true },
        ...repositories,
      ],
      agentDefaults: {},
    },
    runners: new Map(),
  }) as unknown as Definition;

test("with a Meta Repository the others go inside it, and a Work Item for one gets both", () => {
  const def = meta({ owner: "acme", name: "web" });
  const item = { ...started(def, null), foreman_turns: 1 };
  const folders = (only: string | null, of = item, from = def) =>
    planRepositories(from, only, itemRules(of)).map((r) => r.folder);
  assert.deepEqual(folders(null), ["main", "main/api", "main/web"]);
  assert.deepEqual(placeOf(itemRules(item), "acme/main"), {
    folder: "main",
    inside: ["api", "web"],
  });
  const one = started(def, "acme/api");
  assert.deepEqual(folders("acme/api", { ...one, foreman_turns: 1 }), [
    "main",
    "main/api",
  ]);
  // The Meta Repository's rules do not count for work in the other.
  assert.equal(workBranch(one), "nakara/12-login");
  // A Conversation reads them side by side.
  assert.deepEqual(
    conversationRules(def).map((r) => r.folder),
    ["api", "main", "web"],
  );
  // The factory's layout can change; the item's does not, and a new repository joins it.
  const later = meta({ owner: "acme", name: "docs" });
  Object.assign(later.factory.repositories[1] ?? {}, { meta: false });
  const plan = currentPlan(item, later);
  assert.deepEqual(
    plan?.repositories.map((r) => r.folder),
    ["main", "main/api", "main/web", "main/docs"],
  );
});

test("two repositories of the same name get folders of their own", () => {
  const def = meta(
    { owner: "other", name: "API" },
    { owner: "x", name: "main" },
  );
  assert.deepEqual(
    itemRules(started(def, null)).map((r) => [r.slug, r.folder]),
    [
      ["acme/main", "main"],
      ["acme/api", "main/api"],
      ["other/API", "main/other-API"],
      ["x/main", "main/main"],
    ],
  );
});

test("moving a one-repository item brings the new repository into its plan, inside the Meta Repository", () => {
  const def = {
    factory: {
      repositories: [
        { owner: "o", name: "main", meta: true },
        { owner: "o", name: "web" },
        { owner: "o", name: "api", baseBranch: "develop" },
        { owner: "o", name: "later", deferred: true },
      ],
      agentDefaults: {},
    },
    runners: new Map(),
  } as unknown as Definition;
  const item = {
    id: 7,
    title: "Fix login",
    request: "R",
    repo: "o/web",
    repository_plan: null as string | null,
    foreman_turns: 0,
  };
  item.repository_plan = JSON.stringify(currentPlan(item, def));
  item.foreman_turns = 1;
  const state = { messages: [], taken: [], busy: false };
  const change = workChange(item, def, state);
  assert.deepEqual(change?.current, {
    repo: "o/web",
    branch: "nakara/7-fix-login",
  });
  assert.deepEqual(
    change?.repositories.map((r) => [r.slug, r.base]),
    [
      ["o/main", null],
      ["o/web", null],
      ["o/api", "develop"],
    ],
  );
  const work = { repo: "o/api", branch: "fix/login" };
  const moved = { ...item, ...movedWork(item, def, work) };
  assert.equal(moved.repo, "o/api");
  assert.equal(workBranch(moved), "fix/login");
  assert.equal(requiredBase(moved, "o/api"), "develop");
  assert.deepEqual(
    planRepositories(def, moved.repo, itemRules(moved)).map((r) => [
      r.slug,
      r.folder,
      r.inside,
    ]),
    // The first clone stays where it is, and git still does not list it.
    [
      ["o/main", "main", ["web", "api"]],
      ["o/api", "main/api", []],
    ],
  );
  // An item of every repository keeps them all.
  const all = { ...item, repo: null };
  assert.equal(movedWork(all, def, work).repo, null);
  assert.equal(
    workChange({ ...item, repository_plan: null }, def, state),
    null,
  );
});
