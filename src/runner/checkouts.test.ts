import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import type { Definition } from "../definition/load.ts";
import { readOnlyCheckouts } from "./workspace.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commit = (seed: string, text: string) => {
  writeFileSync(join(seed, "app.txt"), text);
  git(seed, "add", ".");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", text);
};

/** A GitHub stand-in (`seed`) and the cache ensureBareClone would have made of it. */
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "nakara-checkouts-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seed = join(root, "seed");
  mkdirSync(seed);
  git(seed, "init", "--quiet", "--initial-branch=main");
  commit(seed, "v1");
  const cache = join(root, "cache");
  const bare = join(cache, "acme", "app.git");
  mkdirSync(join(cache, "acme"), { recursive: true });
  git(root, "clone", "--bare", "--quiet", seed, bare);
  git(
    bare,
    "config",
    "remote.origin.fetch",
    "+refs/heads/*:refs/remotes/origin/*",
  );
  const def = {
    factory: {
      repositories: [
        { owner: "acme", name: "app", deferred: false },
        { owner: "acme", name: "later", deferred: true },
      ],
    },
  } as unknown as Definition;
  const turn = join(root, "turn");
  const checkouts = () =>
    readOnlyCheckouts(
      def,
      { repoCacheDir: cache },
      join(turn, "root"),
      join(turn, "internal"),
    );
  return { seed, bare, checkouts };
}

test("a Conversation reads each repository at its default branch, the latest on every turn", async (t) => {
  const f = fixture(t);
  const [repo, ...rest] = await f.checkouts();
  assert.equal(rest.length, 0);
  assert.equal(repo?.slug, "acme/app");
  assert.equal(repo?.defaultBranch, "main");
  assert.equal(repo?.bare, f.bare);
  assert.equal(readFileSync(join(repo?.path ?? "", "app.txt"), "utf8"), "v1");

  commit(f.seed, "v2");
  const [again] = await f.checkouts();
  assert.equal(again?.path, repo?.path);
  assert.equal(readFileSync(join(again?.path ?? "", "app.txt"), "utf8"), "v2");
});
