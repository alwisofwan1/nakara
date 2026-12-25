import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import type { Config } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import type { Definition } from "../definition/load.ts";
import type { RepositoryRulesEdit } from "../definition/write.ts";
import type { MergedPr } from "../domain/rules-proposal.ts";
import type { TurnRequest } from "../harness/claude.ts";
import type { Workspace } from "../runner/workspace.ts";
import { quietTelemetry } from "../telemetry/metrics.ts";
import { RulesChecks } from "./rules-check.ts";

const FACTORY = 1;

async function setup(t: TestContext, { image = "img" as string | null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "nakara-rules-"));
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
  });
  const old = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "model-token";
  t.after(async () => {
    if (old === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = old;
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const def = {
    foreman: { runner: "std", harness: { kind: "claude", model: "opus" } },
    runners: new Map([
      ["std", { platform: { linux: { dockerImage: image } } }],
    ]),
    factory: { repositories: [], agentDefaults: {} },
  } as unknown as Definition;
  const file: Record<string, Record<string, unknown>> = {};
  const state = {
    file,
    held: null as string | null,
    refuse: null as string | null,
    answer: {} as unknown,
    merged: [] as MergedPr[],
    requests: [] as TurnRequest[],
    ok: true,
  };
  const checks = new RulesChecks(
    store,
    { workDir: join(dir, "work"), dataDir: dir } as Config,
    FACTORY,
    {
      definition: () => def,
      held: () => state.held,
      rules: async () => file,
      save: async (edits: RepositoryRulesEdit[]) => {
        if (state.refuse) return state.refuse;
        for (const { repo, ...rule } of edits)
          file[repo] = { ...file[repo], ...rule };
        return null;
      },
    },
    quietTelemetry(),
  );
  checks.io = {
    clones: async (_def, root) => {
      await mkdir(join(root, "api"), { recursive: true });
      await writeFile(join(root, "api/README.md"), "Run `uv sync` first.\n");
      await writeFile(join(dir, "secret"), "outside the repository\n");
      await symlink(join(dir, "secret"), join(root, "api/link")).catch(
        () => undefined,
      );
      return ["main", "api"].map((name) => ({
        slug: `o/${name}`,
        path: join(root, name),
        bare: join(dir, name),
        baseBranch: "main",
      })) as Workspace["repos"];
    },
    merged: async () => state.merged,
    hasBranch: async (_repo, branch) => branch !== "gone",
    docker: async () => ({ image: "img", mounts: ["/w"], home: "/h" }) as never,
    turn: async (request) => {
      state.requests.push(request);
      return {
        ok: state.ok,
        sessionId: null,
        result: `Done.\n\`\`\`json\n${JSON.stringify(state.answer)}\n\`\`\``,
        error: state.ok ? null : "over budget",
        costUsd: 0.25,
        numTurns: 1,
        durationMs: 1,
      };
    },
  };
  const check = async () => {
    assert.deepEqual(checks.start(), { ok: true });
    await checks.settled();
    return {
      check: store.repos.rules.latest(FACTORY),
      proposals: store.repos.rules.open(FACTORY),
    };
  };
  return { store, checks, state, file, check };
}

const develop = Array.from({ length: 6 }, (_, i) => ({
  number: i + 1,
  head: "feat/login",
  base: "develop",
}));
const ANSWER = {
  meta: null,
  repositories: [
    {
      repo: "o/api",
      baseBranch: { value: "develop", evidence: [{ pr: 2 }, { pr: 99 }] },
      setup: {
        value: ["uv sync"],
        evidence: [
          { file: "api/README.md", quote: "Run `uv sync` first" },
          { file: "api/README.md", quote: "never written here" },
          { file: "api/link", quote: "outside the repository" },
          { file: "../../secret", quote: "outside the repository" },
        ],
      },
      needs: ["uv"],
    },
  ],
};

test("a strong branch rule applies and can be undone; setup waits, with only the evidence that is there", async (t) => {
  const { store, checks, state, file, check } = await setup(t);
  state.merged = develop;
  state.answer = ANSWER;
  const first = await check();
  assert.equal(first.check?.status, "done");
  assert.deepEqual(first.check?.needs, [{ repo: "o/api", what: "uv" }]);
  assert.deepEqual(
    first.proposals.map((p) => [p.field, p.strength, p.status, p.evidence]),
    [
      [
        "baseBranch",
        "strong",
        "applied",
        [{ note: "6 of the last 6 merged pull requests follow it" }, { pr: 2 }],
      ],
      [
        "setup",
        "documented",
        "waiting",
        [{ file: "api/README.md", quote: "Run `uv sync` first" }],
      ],
    ],
  );
  assert.deepEqual(file, { "o/api": { baseBranch: "develop" } });
  // The cost counts toward the Daily Budget.
  assert.equal(store.repos.runs.spentSince(FACTORY, "2000"), 0.25);

  const [base, setupRule] = first.proposals;
  assert.ok(base && setupRule);
  assert.ok((await checks.decide([setupRule.id], "approve")).ok);
  assert.ok((await checks.decide([base.id], "undo")).ok);
  assert.deepEqual(file, { "o/api": { baseBranch: null, setup: ["uv sync"] } });
  // Decided once, and an undone rule does not come back.
  assert.equal((await checks.decide([setupRule.id], "refuse")).ok, false);
  assert.deepEqual((await check()).proposals, []);
});

test("the model gets the clones read-only, no tool that writes, no GitHub token and a cost limit", async (t) => {
  const { store, state, check } = await setup(t);
  store.repos.factorySettings.saveLimits(FACTORY, {
    rulesCheckUsd: 1.5,
    rulesCheckModel: { harness: "claude", model: "haiku", effort: null },
  });
  state.answer = ANSWER;
  await check();
  const [request] = state.requests;
  assert.ok(request?.docker);
  assert.deepEqual(request.docker.mounts, []);
  assert.ok(request.docker.readOnly?.includes(request.cwd));
  assert.deepEqual(request.allowedTools, ["Read", "Grep", "Glob"]);
  // Offered no other tool: dontAsk alone still runs Bash commands that read.
  assert.deepEqual(request.tools, ["Read", "Grep", "Glob"]);
  assert.equal(request.model, "haiku");
  assert.equal(request.maxBudgetUsd, 1.5);
  assert.ok(!Object.keys(request.env ?? {}).some((k) => /^GH_|GITHUB/.test(k)));
});

test("a rule that is set, impossible or refused by the write does not apply", async (t) => {
  const { checks, state, file, check } = await setup(t);
  state.merged = develop;
  state.answer = ANSWER;
  state.refuse = "factory.yaml changed";
  // Not written: it waits instead.
  const waiting = (await check()).proposals;
  assert.deepEqual(
    waiting.map((p) => p.status),
    ["waiting", "waiting"],
  );
  assert.deepEqual(await checks.decide([waiting[0]?.id ?? 0], "approve"), {
    ok: false,
    reason: "factory.yaml changed",
  });
  state.refuse = null;
  // The Operator's own rules stay, and a branch that does not exist is no rule.
  file["o/api"] = { baseBranch: "release", setup: [] };
  assert.deepEqual((await check()).proposals, []);
  file["o/api"] = {};
  state.answer = {
    repositories: [
      { repo: "o/api", baseBranch: { value: "gone", evidence: [] } },
    ],
  };
  assert.deepEqual((await check()).proposals, []);
});

test("an undo leaves a rule the Operator changed since alone", async (t) => {
  const { checks, state, file, check } = await setup(t);
  state.merged = develop;
  state.answer = ANSWER;
  const [base] = (await check()).proposals;
  file["o/api"] = { baseBranch: "release" };
  assert.ok((await checks.decide([base?.id ?? 0], "undo")).ok);
  assert.deepEqual(file["o/api"], { baseBranch: "release" });
});

test("a repository that cannot be read is named, and the check goes on without it", async (t) => {
  const { checks, state, check } = await setup(t);
  const { clones } = checks.io;
  checks.io.clones = async (...args) =>
    Object.assign(await clones(...args), {
      skipped: [{ repo: "o/gone", reason: "not found" }],
    });
  state.answer = ANSWER;
  const done = await check();
  assert.equal(done.check?.status, "done");
  assert.equal(done.check?.error, "o/gone was not checked: not found");
  assert.equal(done.proposals.length, 2);
});

test("a failed check keeps its cost and what waited; a held factory or no container starts no model", async (t) => {
  const { checks, state, check } = await setup(t);
  state.answer = ANSWER;
  assert.equal((await check()).proposals.length, 2);
  state.ok = false;
  const failed = await check();
  assert.equal(failed.check?.status, "failed");
  assert.equal(failed.check?.error, "over budget");
  assert.equal(failed.check?.costUsd, 0.25);
  assert.equal(failed.proposals.length, 2);
  state.held = "The factory is paused";
  assert.deepEqual(checks.start(), {
    ok: false,
    reason: "The factory is paused.",
  });
  const bare = await setup(t, { image: null });
  assert.match((await bare.check()).check?.error ?? "", /only in a container/);
  assert.equal(bare.state.requests.length, 0);
});

test("a check leaves the Foreman's proposal; approving one rule drops the others for the same thing", async (t) => {
  const { store, checks, state, file, check } = await setup(t);
  const { rules } = store.repos;
  const item = store.createItem({ title: "T", request: "R", source: "manual" });
  const propose = (value: string[]) =>
    rules.propose(FACTORY, item.id, {
      repo: "o/api",
      field: "setup",
      value,
      reason: "It failed without.",
    });
  propose(["make deps"]);
  state.answer = {
    repositories: [
      ANSWER.repositories[0] && { ...ANSWER.repositories[0], baseBranch: null },
    ],
  };
  const { proposals } = await check();
  assert.deepEqual(
    proposals.map((p) => [p.value, p.itemId]),
    [
      [["make deps"], item.id],
      [["uv sync"], null],
    ],
  );
  const ids = proposals.map((p) => p.id);
  const both = await checks.decide(ids, "approve");
  assert.match(both.ok ? "" : both.reason, /set the same thing/);
  assert.deepEqual(file, {});
  assert.ok((await checks.decide(ids.slice(0, 1), "approve")).ok);
  assert.deepEqual(file["o/api"], { setup: ["make deps"] });
  assert.deepEqual(rules.open(FACTORY), []);
  // The next proposal shows what it would replace.
  propose(["uv sync --all"]);
  assert.deepEqual(
    (await checks.proposals()).map((p) => p.replaces),
    [["make deps"]],
  );
  // The same rule from a check is not listed twice.
  file["o/api"] = {};
  propose(["uv sync"]);
  assert.equal((await check()).proposals.length, 1);
});
