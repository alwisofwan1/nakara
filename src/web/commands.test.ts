import assert from "node:assert/strict";
import { test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { OPEN_PRS } from "../intake/pull-request-sweep.ts";
import type { Factory } from "../orchestrator/factory.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { answerCommand, parseCommand } from "./commands.ts";

const NOW = new Date("2026-12-16T12:00:00.000Z");

/** Default (acme/app) and, with `docs`, a second factory Docs (acme/docs). */
function fixture({ docs = false, env = {} as NodeJS.ProcessEnv } = {}) {
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: stubFactorySeed,
  });
  if (docs)
    store.repos.factories.createFactory({
      ...stubFactorySeed(),
      slug: "docs",
      name: "Docs",
      foreman_handle: "docs",
      definition_dir: "docs",
    });
  const registry = new FactoryRegistry(store, loadConfig(env));
  const repos = ["app", "docs"];
  registry.factories.forEach((f, i) => {
    f.definition = {
      factory: { repositories: [{ owner: "acme", name: repos[i] }] },
    } as unknown as Factory["definition"];
  });
  return { store, registry };
}

test("a command is the first word after /, its argument the rest; other text is no command", () => {
  assert.deepEqual(parseCommand("/inbox"), { name: "inbox", arg: "" });
  assert.deepEqual(parseCommand("  /PRS "), { name: "prs", arg: "" });
  assert.deepEqual(parseCommand("/status #12"), { name: "status", arg: "#12" });
  assert.deepEqual(parseCommand("/report"), { name: "report", arg: "" });
  assert.equal(parseCommand("/work"), null);
  assert.equal(parseCommand("/new"), null);
  assert.equal(parseCommand("what is in the /inbox?"), null);
  assert.equal(parseCommand("/inboxes"), null);
});

test("/inbox lists what waits on the Operator, newest first, each with its link; nothing waiting says so", () => {
  const { store, registry } = fixture({
    env: { NAKARA_PUBLIC_URL: "https://nakara.example" },
  });
  assert.match(
    answerCommand(registry, { name: "inbox", arg: "" }, { now: NOW }),
    /^Nothing needs you\./,
  );
  const spec = store.createItem({
    title: "Add login",
    request: "r",
    source: "manual",
  });
  store.addApproval(spec.id, "spec", "Approve the login spec?", null);
  const asked = store.createItem({
    title: "Fix footer",
    request: "r",
    source: "manual",
  });
  store.addApproval(asked.id, "question", "Which repo?", null);
  store.createItem({ title: "Quiet", request: "r", source: "manual" });

  const answer = answerCommand(
    registry,
    { name: "inbox", arg: "" },
    { now: NOW },
  );
  assert.match(answer, /^\*\*Needs you \(2\)\*\*/);
  assert.match(
    answer,
    new RegExp(
      `\\[#${spec.id} Add login\\]\\(https://nakara\\.example/items/${spec.id}\\)`,
    ),
  );
  assert.match(answer, /Approve the login spec\?/);
  assert.match(answer, /Which repo\?/);
  assert.doesNotMatch(answer, /Quiet/);
  // On the web the links stay inside Nakara.
  const web = answerCommand(
    registry,
    { name: "inbox", arg: "" },
    { now: NOW, links: "" },
  );
  assert.match(web, new RegExp(`\\(/items/${spec.id}\\)`));
});

test("/prs lists the open pull requests the GitHub poll last read, with checks, review and their Work Item; a failed or missing read says so", () => {
  const { store, registry } = fixture({ docs: true });
  const item = store.createItem({
    title: "Add login",
    request: "r",
    source: "manual",
  });
  store.updateItem(item.id, { pr_url: "https://github.com/acme/app/pull/14" });
  store.setKv(
    `${OPEN_PRS}acme/app`,
    JSON.stringify({
      at: "2026-12-16T11:57:00.000Z",
      error: null,
      pullRequests: [
        {
          repo: "acme/app",
          number: 14,
          title: "Add login",
          url: "https://github.com/acme/app/pull/14",
          author: "nakara-bot",
          draft: false,
          checks: "failing",
          reviewDecision: "REVIEW_REQUIRED",
          reviewRequested: ["alwi"],
          updatedAt: "2026-12-16T11:00:00.000Z",
        },
        {
          repo: "acme/app",
          number: 15,
          title: "Bump deps",
          url: "https://github.com/acme/app/pull/15",
          author: "dependabot",
          draft: true,
          checks: "passing",
          reviewDecision: null,
          reviewRequested: [],
          updatedAt: "2026-12-16T10:00:00.000Z",
        },
      ],
    }),
  );
  const answer = answerCommand(
    registry,
    { name: "prs", arg: "" },
    { now: NOW },
  );
  assert.match(answer, /^\*\*Open pull requests \(2\)\*\*/);
  assert.match(
    answer,
    /\[acme\/app#14 Add login\]\(https:\/\/github\.com\/acme\/app\/pull\/14\)/,
  );
  assert.match(answer, /checks failing/);
  assert.match(answer, /review required/);
  assert.match(answer, new RegExp(`Work Item #${item.id}`));
  assert.match(answer, /draft/);
  assert.match(answer, /read 3 min ago/);
  // acme/docs was never read.
  assert.match(answer, /acme\/docs: not read yet/);

  store.setKv(
    `${OPEN_PRS}acme/docs`,
    JSON.stringify({ at: null, error: "gh: rate limited", pullRequests: [] }),
  );
  assert.match(
    answerCommand(registry, { name: "prs", arg: "" }, { now: NOW }),
    /acme\/docs: the last read failed \(gh: rate limited\)/,
  );
  // A factory's channel lists its own repositories only.
  const docs = registry.factories[1]?.record?.id;
  assert.doesNotMatch(
    answerCommand(
      registry,
      { name: "prs", arg: "" },
      { now: NOW, factoryId: docs },
    ),
    /acme\/app/,
  );
});

test("/status #id gives the Work Item's state, what it waits on, its PR and cost; an unknown or missing id says how to ask", () => {
  const { store, registry } = fixture();
  const item = store.createItem({
    title: "Add login",
    request: "r",
    source: "manual",
  });
  store.updateItem(item.id, {
    pr_url: "https://github.com/acme/app/pull/14",
    cost_usd: 1.5,
  });
  store.addApproval(item.id, "question", "Which repo?", null);
  const answer = answerCommand(
    registry,
    { name: "status", arg: `#${item.id}` },
    { now: NOW },
  );
  assert.match(answer, new RegExp(`^\\*\\*#${item.id} Add login\\*\\*`));
  assert.match(answer, /Which repo\?/);
  assert.match(answer, /PR #14/);
  assert.match(answer, /\$1\.50/);
  assert.equal(
    answerCommand(
      registry,
      { name: "status", arg: String(item.id) },
      { now: NOW },
    ),
    answer,
  );
  assert.match(
    answerCommand(registry, { name: "status", arg: "#999" }, { now: NOW }),
    /^No Work Item #999\./,
  );
  assert.match(
    answerCommand(registry, { name: "status", arg: "" }, { now: NOW }),
    /^Name the Work Item: \/status #12\./,
  );
});

test("/report in a chat gives today's numbers as text", () => {
  const { registry } = fixture();
  const answer = answerCommand(
    registry,
    { name: "report", arg: "" },
    { now: NOW },
  );
  assert.match(answer, /^\*\*Report\*\*/);
  assert.match(answer, /merged today/);
  assert.match(answer, /\$0\.00/);
});
