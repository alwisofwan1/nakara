import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import type { Definition } from "../definition/load.ts";
import { currentPlan } from "../domain/repository-plan.ts";
import { diffRepos, startSnapshots } from "./snapshot.ts";
import { prepareWorkspace, startsInMeta } from "./workspace.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** GitHub stand-ins for acme/main, the Meta Repository, and acme/api, with their caches. */
function fixture(t: TestContext, mainFiles: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "nakara-workspace-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, Record<string, string>> = {
    main: { "CLAUDE.md": "Rules\n", ...mainFiles },
    api: { "api.txt": "v1\n" },
  };
  for (const [name, content] of Object.entries(files)) {
    const seed = join(root, "seed", name);
    mkdirSync(seed, { recursive: true });
    git(seed, "init", "--quiet", "--initial-branch=main");
    for (const [path, text] of Object.entries(content)) {
      mkdirSync(join(seed, path, ".."), { recursive: true });
      writeFileSync(join(seed, path), text);
    }
    git(seed, "add", ".");
    git(
      seed,
      ...["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "v1"],
    );
    const bare = join(root, "cache", "acme", `${name}.git`);
    git(root, "clone", "--bare", "--quiet", seed, bare);
    git(
      bare,
      ...[
        "config",
        "remote.origin.fetch",
        "+refs/heads/*:refs/remotes/origin/*",
      ],
    );
  }
  const def = {
    factory: {
      repositories: [
        { owner: "acme", name: "api", setup: ["echo ok > .git/ok"] },
        { owner: "acme", name: "main", meta: true, setup: [] },
      ],
      agentDefaults: {},
    },
    runners: new Map(),
  } as unknown as Definition;
  const dirs = {
    workDir: join(root, "work"),
    repoCacheDir: join(root, "cache"),
  };
  const rules = currentPlan(
    { repo: null, repository_plan: null, foreman_turns: 0 },
    def,
  )?.repositories;
  const prepare = (only: string | null = null) =>
    prepareWorkspace(def, 1, dirs, only, "claude", null, rules);
  return { root, def, prepare };
}

test("the other repositories are cloned inside the Meta Repository, which does not see them", async (t) => {
  const { prepare } = fixture(t);
  const ws = await prepare("acme/api");
  const [main, api] = ws.repos;
  assert.equal(main?.path, join(ws.root, "main"));
  assert.equal(api?.path, join(ws.root, "main", "api"));
  assert.equal(git(main?.path ?? "", "status", "--porcelain"), "");
  assert.equal(git(api?.path ?? "", "log", "-1", "--format=%s"), "v1");
  // Its own setup ran, and nothing failed.
  assert.ok(existsSync(join(api?.path ?? "", ".git", "ok")));
  assert.deepEqual(ws.setupFailures, []);
  // Those that build start there; those that judge do not.
  assert.equal(startsInMeta(ws, "IMPLEMENT"), main?.path);
  for (const type of ["REVIEW", "VERIFY", "SCORE", "PICK"] as const)
    assert.equal(startsInMeta(ws, type), null);
  // Prepared again, the clones stay.
  writeFileSync(join(api?.path ?? "", "api.txt"), "v2\n");
  await prepare("acme/api");
  assert.equal(git(api?.path ?? "", "status", "--porcelain"), "M api.txt");
});

test("each clone's change is its own, also when the agent takes the exclusion back", async (t) => {
  const { prepare } = fixture(t);
  const { repos } = await prepare();
  const started = await startSnapshots(repos);
  const [main, api] = repos.map((r) => r.path);
  writeFileSync(join(main ?? "", ".gitignore"), "!api/\n!/api/**\n");
  writeFileSync(join(api ?? "", "api.txt"), "v2\n");
  for (const gitDir of [true, false]) {
    if (!gitDir) rmSync(join(api ?? "", ".git"), { recursive: true });
    const [ofMain, ofApi] = await diffRepos(started, repos);
    assert.equal(ofMain?.error, null);
    assert.match(ofMain?.diff ?? "", /\.gitignore/);
    assert.doesNotMatch(ofMain?.diff ?? "", /api\.txt|a\/api|b\/api/);
    assert.match(ofApi?.diff ?? "", /\+v2/);
  }
});

test("a setup command that fails is told to every run, and the next one still runs", async (t) => {
  const { def, prepare } = fixture(t);
  Object.assign(def.factory.repositories[0] ?? {}, {
    setup: ["echo first >&2; echo no such tool >&2; exit 3", "touch .git/ok"],
  });
  for (const _ of ["made", "found"]) {
    const ws = await prepare();
    assert.deepEqual(ws.setupFailures, [
      {
        slug: "acme/api",
        command: "echo first >&2; echo no such tool >&2; exit 3",
        error: "no such tool",
      },
    ]);
    assert.ok(existsSync(join(ws.root, "main", "api", ".git", "ok")));
  }
});

test("a Meta Repository with something of its own where a clone goes stops with the reason", async (t) => {
  const taken: Record<string, string>[] = [
    { api: "a file\n" },
    { "api/README.md": "a folder\n" },
  ];
  for (const files of taken)
    await assert.rejects(
      fixture(t, files).prepare(),
      /has a file, folder or submodule "api" of its own, where the clone of acme\/api goes/,
    );
});

test("a link an agent put in place of the Meta Repository is never followed", async (t) => {
  const { root, prepare } = fixture(t);
  const ws = await prepare("acme/main");
  const outside = join(root, "outside");
  renameSync(join(ws.root, "main"), outside);
  symlinkSync(outside, join(ws.root, "main"));
  await assert.rejects(prepare(), /is not a clone of acme\/main any more/);
  assert.ok(!readdirSync(outside).includes("api"));
  // Nor when a run's change is read.
  assert.deepEqual(await startSnapshots(ws.repos), []);
});
