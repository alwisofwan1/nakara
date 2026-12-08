import assert from "node:assert/strict";
import { test } from "node:test";

import { Store } from "../db.ts";
import { loadDefinition } from "../definition/load.ts";
import {
  agentTokenOf,
  agentTokenNotes,
  agentTokenSecret,
  agentTokenWarnings,
  checkAgentToken,
  factoryTokenVariable,
  type Gh,
  readAgentTokenCheck,
} from "./agent-token.ts";

test("a factory's own variable: the slug upper-cased, - as _, after a double underscore", () => {
  assert.equal(factoryTokenVariable("acme"), "NAKARA_AGENT_GH_TOKEN__ACME");
  assert.equal(
    factoryTokenVariable("client-app-2"),
    "NAKARA_AGENT_GH_TOKEN__CLIENT_APP_2",
  );
  // Slugs are a-z, 0-9 and -, so distinct slugs never share a variable.
  const slugs = ["a-b", "ab", "a--b", "a-b-", "a"];
  assert.equal(new Set(slugs.map(factoryTokenVariable)).size, slugs.length);
});

test("the own token, else the shared one, else the personal opt-in, else none", () => {
  const env = {
    NAKARA_AGENT_GH_TOKEN: "shared",
    NAKARA_AGENT_GH_TOKEN__CLIENT: "client",
    NAKARA_ALLOW_PERSONAL_GH_TOKEN: "1",
  };
  assert.deepEqual(agentTokenOf("client", env), {
    source: "own",
    variable: "NAKARA_AGENT_GH_TOKEN__CLIENT",
  });
  assert.equal(agentTokenSecret("client", env), "client");
  assert.deepEqual(agentTokenOf("acme", env), {
    source: "shared",
    variable: "NAKARA_AGENT_GH_TOKEN",
  });
  assert.equal(agentTokenSecret("acme", env), "shared");
  // A standalone factory has no slug and so no own token.
  assert.equal(agentTokenOf(undefined, env).source, "shared");
  // An empty value counts as unset.
  assert.equal(
    agentTokenOf("client", { ...env, NAKARA_AGENT_GH_TOKEN__CLIENT: "" })
      .source,
    "shared",
  );
  assert.deepEqual(
    agentTokenOf("acme", { NAKARA_ALLOW_PERSONAL_GH_TOKEN: "1" }),
    { source: "personal", variable: null },
  );
  assert.equal(
    agentTokenSecret("acme", { NAKARA_ALLOW_PERSONAL_GH_TOKEN: "1" }),
    undefined,
  );
  assert.deepEqual(agentTokenOf("acme", {}), {
    source: "none",
    variable: null,
  });
});

test("the token check records the repositories the token cannot push to, never the token", async () => {
  const loaded = await loadDefinition("factory", {
    kind: "claude",
    model: undefined,
  });
  if (!loaded.ok) throw new Error("the bundled factory must load");
  const def = {
    ...loaded.definition,
    factory: {
      ...loaded.definition.factory,
      repositories: [
        { owner: "acme", name: "app" },
        { owner: "client", name: "app" },
        { owner: "acme", name: "later", deferred: true },
      ],
    },
  } as typeof loaded.definition;
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const seen: { repo: string | undefined; token: string | undefined }[] = [];
  const gh: Gh = async (args, env) => {
    seen.push({ repo: args[1], token: env?.GH_TOKEN });
    return args[1] === "repos/client/app"
      ? { ok: false, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
      : { ok: true, stdout: "true\n", stderr: "" };
  };
  const env = { NAKARA_AGENT_GH_TOKEN__BOX: "github_pat_box_secret" };
  await checkAgentToken(store, "box", def, gh, env);
  // The factory's own token, and no deferred repository.
  assert.deepEqual(seen, [
    { repo: "repos/acme/app", token: "github_pat_box_secret" },
    { repo: "repos/client/app", token: "github_pat_box_secret" },
  ]);
  const check = readAgentTokenCheck(store, "box");
  assert.equal(check?.source, "own");
  assert.deepEqual(check?.problems, ["The agent token can't see client/app."]);
  assert.ok(!(store.getKv("agent-token:box") ?? "").includes("secret"));
  const [warning] = agentTokenWarnings(store, "box", env);
  assert.match(
    warning ?? "",
    /can't see client\/app.*Agents of box could not push/,
  );
  // Once the factory runs with another token, the old finding no longer applies.
  assert.deepEqual(
    agentTokenWarnings(store, "box", { NAKARA_AGENT_GH_TOKEN: "x" }),
    [],
  );
  // Factories record their checks apart.
  assert.equal(readAgentTokenCheck(store, "other"), null);
});

test("the token check warns when the token cannot read a repository's CI, naming the permission", async () => {
  const loaded = await loadDefinition("factory", {
    kind: "claude",
    model: undefined,
  });
  if (!loaded.ok) throw new Error("the bundled factory must load");
  const def = {
    ...loaded.definition,
    factory: {
      ...loaded.definition.factory,
      repositories: [
        { owner: "acme", name: "app" },
        { owner: "acme", name: "unchecked" },
      ],
    },
  } as typeof loaded.definition;
  const env = { NAKARA_AGENT_GH_TOKEN: "github_pat_shared_secret" };
  const run = async (refuse: RegExp | null) => {
    const store = new Store(":memory:", { defaultBudgetUsd: 15 });
    // The repository check knows acme/app's default branch, not acme/unchecked's.
    store.setKv(
      "repo:acme/app",
      JSON.stringify({
        checkedAt: "",
        fetchedAt: "",
        defaultBranch: "main",
        error: null,
      }),
    );
    const paths: string[] = [];
    const gh: Gh = async (args, ghEnv) => {
      const path = args[1] ?? "";
      paths.push(path);
      assert.equal(ghEnv?.GH_TOKEN, "github_pat_shared_secret");
      if (refuse?.test(path))
        return {
          ok: false,
          stdout: "",
          stderr:
            "gh: Resource not accessible by personal access token (HTTP 403)",
        };
      return {
        ok: true,
        stdout:
          path.endsWith("/app") || path.endsWith("/unchecked")
            ? "true\n"
            : "{}",
        stderr: "",
      };
    };
    await checkAgentToken(store, "box", def, gh, env);
    return { store, paths };
  };

  // Every read answers: no warning, and one request per kind on acme/app only.
  const ok = await run(null);
  assert.deepEqual(agentTokenWarnings(ok.store, "box", env), []);
  assert.deepEqual(
    ok.paths.filter((p) => !/^repos\/acme\/(app|unchecked)$/.test(p)).sort(),
    [
      "repos/acme/app/actions/runs?per_page=1",
      "repos/acme/app/commits/main/check-runs?per_page=1",
      "repos/acme/app/commits/main/status",
    ],
  );

  // Actions and statuses refused: both permissions are named.
  const refused = await run(/actions|status$/);
  const [warning, ...rest] = agentTokenWarnings(refused.store, "box", env);
  assert.deepEqual(rest, []);
  assert.match(
    warning ?? "",
    /can't read the workflow runs, logs and artifacts and commit statuses of acme\/app: give it Actions read and Commit statuses read/,
  );
  assert.match(warning ?? "", /Agents of box cannot see why its checks fail/);
  assert.ok(!(refused.store.getKv("agent-token:box") ?? "").includes("secret"));

  // Check runs alone refused (a private repository): no permission fixes it,
  // and workflow runs still read, so a note and no warning.
  const checks = await run(/check-runs/);
  assert.deepEqual(agentTokenWarnings(checks.store, "box", env), []);
  assert.deepEqual(
    [...agentTokenNotes(checks.store, "box", env)],
    [
      [
        "acme/app",
        "Check runs of acme/app are not readable with a fine-grained token; agents read GitHub Actions results through the Actions API instead.",
      ],
    ],
  );
  // Once the factory runs with another token, the note no longer applies.
  assert.equal(
    agentTokenNotes(checks.store, "box", { NAKARA_AGENT_GH_TOKEN__BOX: "x" })
      .size,
    0,
  );

  // Check runs and workflow runs refused: the warning names both, and no note.
  const both = await run(/check-runs|actions/);
  assert.deepEqual(agentTokenWarnings(both.store, "box", env), [
    "The agent token can't read the workflow runs, logs and artifacts and check runs of acme/app: give it Actions read on that repository. Agents of box cannot see why its checks fail.",
  ]);
  assert.equal(agentTokenNotes(both.store, "box", env).size, 0);

  // A failure that is not a refusal leaves the question open.
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  store.setKv("repo:acme/app", JSON.stringify({ defaultBranch: "main" }));
  await checkAgentToken(
    store,
    "box",
    def,
    async (args) =>
      /^repos\/acme\/\w+$/.test(args[1] ?? "")
        ? { ok: true, stdout: "true\n", stderr: "" }
        : { ok: false, stdout: "", stderr: "gh: HTTP 502" },
    env,
  );
  assert.deepEqual(agentTokenWarnings(store, "box", env), []);
});
