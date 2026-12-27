// Isolated browser fixture: production server, Store and poller; no external intake or agents.
import { readFactoryFile } from "../src/definition/write.ts";
import { execFileSync } from "node:child_process";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { snapshot } from "../src/backup.ts";
import { loadConfig } from "../src/config.ts";
import { Store, stubFactorySeed } from "../src/db.ts";
import { GithubPoller } from "../src/intake/github.ts";
import type { Factory } from "../src/orchestrator/factory.ts";
import { FactoryRegistry } from "../src/orchestrator/registry.ts";
import type { RunControl } from "../src/orchestrator/run-support.ts";
import {
  endSnapshots,
  recordDiff,
  startSnapshots,
} from "../src/runner/snapshot.ts";
import { internalDir, repoPaths } from "../src/runner/workspace.ts";
import { readReport } from "../src/web/report.ts";
import { createApp } from "../src/web/server.ts";
import type { Gh } from "../src/web/wizard.ts";
import {
  smokeDefinitionDir,
  smokeHarborDir,
  smokeLighthouseDir,
} from "./smoke.ts";

// Agents would get the operator's own gh token: the UI and /healthz must say so.
delete process.env.NAKARA_AGENT_GH_TOKEN;
process.env.NAKARA_ALLOW_PERSONAL_GH_TOKEN = "1";

// The repository's factory/ is also the operator's live definition, so a copy
// pins the switches the smoke tests read: Slack off, Telegram on.
const fixtureSwitches = { "slack-request": false, "telegram-request": true };
const copyFactory = async (dest: string) => {
  await cp("factory", dest, { recursive: true });
  // A second repository, whatever the bundled definition lists: some choices
  // show only when a factory has several.
  const file = join(dest, "factory.yaml");
  const yaml = readFileSync(file, "utf8");
  await writeFile(
    file,
    yaml.replace(
      /^repositories:\n/m,
      "repositories:\n  - owner: acme\n    name: second\n",
    ),
  );
  for (const [name, enabled] of Object.entries(fixtureSwitches)) {
    const path = join(dest, "automations", name, "automation.md");
    const text = readFileSync(path, "utf8");
    const line = `enabled: ${enabled}`;
    writeFileSync(
      path,
      /^enabled: /m.test(text)
        ? text.replace(/^enabled: .*$/m, line)
        : text.replace(/^---\n/, `---\n${line}\n`),
    );
  }
};

// A per-server copy of the definition the smoke test may edit.
const dir = smokeDefinitionDir(Number(process.env.NAKARA_PORT));
await rm(dir, { recursive: true, force: true });
await copyFactory(dir);
// Its Nightly digest has a file, so the Automations page's last switch saves.
await mkdir(join(dir, "automations", "nightly-digest"));
await writeFile(
  join(dir, "automations", "nightly-digest", "automation.md"),
  '---\ndisplayName: Nightly digest\nenabled: true\ntriggers:\n  - provider: schedule\n    event: cron_fired\n    schedule:\n      cron: "0 6 * * *"\n---\nSummarize yesterday\'s work.\n',
);
// A second factory with its own copy, which the factories smoke test breaks and restores.
const harborDir = smokeHarborDir(Number(process.env.NAKARA_PORT));
await rm(harborDir, { recursive: true, force: true });
// What a test that writes it held when an earlier run stopped (tests/harbor.ts).
await rm(`${harborDir}.lock`, { recursive: true, force: true });
await copyFactory(harborDir);
// A third factory whose definition is broken from the start.
const lighthouseDir = smokeLighthouseDir(Number(process.env.NAKARA_PORT));
await rm(lighthouseDir, { recursive: true, force: true });
await mkdir(lighthouseDir, { recursive: true });
await writeFile(join(lighthouseDir, "factory.yaml"), "kind: [unclosed\n");
// A claude that only answers the model lookup, so the model picker shows a fixed list.
const effort = ["low", "medium", "high", "xhigh", "max"];
const fakeClaude = join(dir, "..", "fake-claude");
writeFileSync(
  fakeClaude,
  `#!/bin/sh\nread -r _\necho '${JSON.stringify({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "models",
      response: {
        models: [
          {
            value: "opus",
            resolvedModel: "claude-opus-5-5",
            displayName: "Opus 5.5",
            supportedEffortLevels: effort,
          },
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5-5",
            displayName: "Sonnet 5.5",
            supportedEffortLevels: effort,
          },
          { value: "claude-haiku-4-5", displayName: "Haiku 4.5" },
        ],
      },
    },
  })}'\n`,
  { mode: 0o755 },
);
const config = loadConfig({
  ...process.env,
  NAKARA_CLAUDE_BIN: fakeClaude,
  // The host's real codex must not decide what the smoke pages show.
  NAKARA_CODEX_BIN: "/bin/false",
  NAKARA_DEFINITION_DIR: dir,
  NAKARA_DATA_DIR: join(dir, "..", "data"),
  NAKARA_GITHUB_MIRROR: "false",
  NAKARA_TELEGRAM_BOT_TOKEN: "",
  NAKARA_TELEGRAM_CHAT_ID: "",
});
// Definitions the wizard or Settings wrote in an earlier run of this server.
await rm(join(config.dataDir, "factories"), { recursive: true, force: true });
await rm(join(config.dataDir, "checkouts"), { recursive: true, force: true });
await rm(join(config.dataDir, "archive"), { recursive: true, force: true });
await rm(config.workDir, { recursive: true, force: true });
// A fourth factory, Quarry, Nakara-managed, which the settings smoke test
// renames, moves into a repository folder and deletes.
const quarryDir = join(config.dataDir, "factories", "quarry");
await copyFactory(quarryDir);
// The first factory, "default", runs the per-server definition copy; the
// second, "harbor", its own copy; the third, "lighthouse", has none that loads.
const store = new Store(":memory:", {
  defaultBudgetUsd: 15,
  factory: () => ({ ...stubFactorySeed(), definition_dir: dir }),
});
store.repos.factories.createFactory({
  ...stubFactorySeed(),
  slug: "harbor",
  name: "Harbor",
  avatar_color: "#0e7490",
  definition_dir: harborDir,
});
const lighthouse = store.repos.factories.createFactory({
  ...stubFactorySeed(),
  slug: "lighthouse",
  name: "Lighthouse",
  avatar_color: "#b45309",
  definition_dir: lighthouseDir,
});
const quarry = store.repos.factories.createFactory({
  ...stubFactorySeed(),
  slug: "quarry",
  name: "Quarry",
  avatar_color: "#15803d",
  definition_dir: quarryDir,
  definition_mode: "managed",
});
const registry = new FactoryRegistry(store, config);
const factory = registry.default;
// biome-ignore lint/style/noNonNullAssertion: Registered above.
const harbor = registry.get("harbor")!;
// Work items and follow-ups are created, but no foreman turn or agent ever starts.
// Of the graph of 8 (#46), the "Merged part" merges as it is made, and the
// "Last part" sorts last in the Inbox, which other specs read meanwhile.
for (const f of registry.factories)
  f.pump = async () => {
    store.db.exec(`
UPDATE work_items SET pr_merged = 1, pr_url = 'https://github.com/acme/widgets/pull/46', stage = 'complete', status = 'done'
  WHERE title LIKE 'Merged part%' AND pr_merged = 0;
UPDATE work_items SET updated_at = '2020-01-01T00:00:00.000Z' WHERE title LIKE 'Last part%';`);
  };
// The scheduler starts nothing either; instead the default factory's and
// harbor's fake Foremen answer each queued turn after a pause, long enough
// to see it think: one turn per Conversation at a time, in order (#147).
const answering = new Set<number>();
/** Conversations with a turn being answered now. */
const busy = new Set<number>();
/** What Stop aborts, per turn: the registry's own, which it keeps private. */
const { controllers } = (registry as unknown as { control: RunControl })
  .control;
const said: Record<string, string> = {
  default: "Two work items are open; **none** is blocked.",
  harbor: "Harbor here: the tide import is green.",
};
registry.pump = async () => {
  const live = registry.conversationLive;
  for (const turn of store.repos.runs.queuedConversationTurns()) {
    const slug = registry.byFactoryId(turn.factory_id)?.record?.slug ?? "";
    const id = turn.factory_id;
    if (!said[slug] || answering.has(turn.id) || busy.has(turn.conversation_id))
      continue;
    answering.add(turn.id);
    busy.add(turn.conversation_id);
    // It waits a moment, thinks, starts two tools, then writes a word every
    // 400 ms: a slow CI runner still sees each step. Its turn is `running`
    // while it does, with a controller that Stop aborts, as a real one (#43).
    const tools = ["mcp__nakara__list_work_items", "Read"];
    // A question can ask for more: [fail] fails the turn, [slow] works for a
    // while before it writes, [long] writes for over a minute, and [say]
    // answers the Markdown after it, at once.
    const asked =
      store.repos.conversations.messages(turn.conversation_id).at(-1)?.body ??
      "";
    const failing = asked.includes("[fail]");
    const slow = asked.includes("[slow]");
    const long = asked.includes("[long]");
    const say = asked.split("[say]")[1]?.trim();
    const words = say
      ? [say]
      : long
        ? Array.from({ length: 200 }, (_, at) => `word-${at}`)
        : (said[slug] ?? "").split(" ");
    let step = 0;
    let written = 0;
    const status = () => store.repos.runs.conversationTurn(turn.id)?.status;
    const release = () => {
      live.end(turn.id);
      controllers.delete(turn.id);
      busy.delete(turn.conversation_id);
    };
    const finish = (
      end: "succeeded" | "failed" | "cancelled",
      message: Parameters<typeof store.repos.conversations.addMessage>[1],
    ) => {
      release();
      store.transaction(() => {
        store.repos.runs.finishRun(turn.id, {
          status: end,
          result: end === "succeeded" ? "Answered." : null,
          error: end === "failed" ? "it gave no answer" : null,
          cost_usd: 0.04,
          num_turns: 1,
          duration_ms: 900,
          session_id: null,
          log_path: null,
        });
        store.repos.conversations.addMessage(turn.conversation_id, message);
      });
      // The next Foreman named in this Conversation goes on.
      void registry.pump();
    };
    const foreman = { author: "foreman", factoryId: id, runId: turn.id };
    const stopped = () => {
      const text = live.written(turn.id);
      finish(
        "cancelled",
        text
          ? {
              ...foreman,
              author: "foreman",
              body: text,
              meta: { stopped: true },
            }
          : {
              author: "nakara",
              body: "Stopped before the Foreman answered.",
              meta: { turn: turn.id },
            },
      );
    };
    const tick = () => {
      // Stopped: it writes no more.
      if (status() !== "running") return;
      const tool = tools[step++];
      if (tool) {
        live.tool(turn.id, tool);
        setTimeout(tick, slow && step === tools.length ? 25_000 : 400);
      } else if (failing) {
        finish("failed", {
          author: "nakara",
          body: "The Foreman could not answer: it gave no answer",
          meta: { turn: turn.id },
        });
      } else if (written < words.length) {
        live.text(turn.id, `${written ? " " : ""}${words[written++]}`);
        setTimeout(tick, 400);
      } else {
        finish("succeeded", {
          ...foreman,
          author: "foreman",
          body: words.join(" "),
          meta: {
            tools: { mcp__nakara__list_work_items: 1, Read: 3 },
            costUsd: 0.04,
          },
        });
      }
    };
    setTimeout(() => {
      if (status() !== "queued") {
        // Stopped before it started.
        release();
        void registry.pump();
        return;
      }
      live.begin(turn.conversation_id, turn.id);
      store.repos.runs.markRunStarted(turn.id, "");
      const controller = new AbortController();
      controller.signal.addEventListener("abort", stopped);
      controllers.set(turn.id, controller);
      setTimeout(tick, 1_500);
    }, 500);
  }
};
// The definition page may reload the definition from disk, so the fixture
// overrides are applied again after every successful reload.
function prepare(definition: NonNullable<Factory["definition"]>) {
  definition.factory.repositories = [
    { owner: "acme", name: "widgets" },
    { owner: "acme", name: "gadgets" },
  ];
  // Automations stay listed in the UI, but an explicit empty repo filter keeps
  // every GitHub trigger from polling a real repository.
  for (const automation of definition.automations)
    for (const trigger of automation.frontmatter.triggers)
      if (trigger.provider === "github")
        trigger.filter = { ...trigger.filter, repos: [] };
  // The New work form defaults to a manual automation.
  definition.automations.push({
    name: "nakara-manual",
    agent: definition.foreman.name,
    instructions: "",
    frontmatter: {
      enabled: true,
      displayName: "Nakara manual",
      triggers: [{ provider: "nakara", event: "manual" }],
    },
  });
  // An enabled schedule for Run now; the smoke server starts no scheduler.
  // The default factory has its file: listed last, it stays the last row.
  const digest = definition.automations.findIndex(
    (automation) => automation.name === "nightly-digest",
  );
  if (digest >= 0) {
    definition.automations.push(...definition.automations.splice(digest, 1));
    return;
  }
  definition.automations.push({
    name: "nightly-digest",
    agent: definition.foreman.name,
    instructions: "Summarize yesterday's work.",
    frontmatter: {
      enabled: true,
      displayName: "Nightly digest",
      triggers: [
        {
          provider: "schedule",
          event: "cron_fired",
          schedule: { cron: "0 6 * * *" },
        },
      ],
    },
  });
}
// Repository access is recorded offline: one clone succeeds without branch
// protection, one is refused.
const probe: Factory["probeRepository"] = async (_cache, owner, name) => {
  if (name === "gadgets")
    throw Object.assign(new Error("Command failed"), {
      cmd: `gh repo clone ${owner}/${name}`,
      stderr: `GraphQL: Could not resolve to a Repository with the name '${owner}/${name}'. (repository)`,
    });
  return {
    defaultBranch: "main",
    protection:
      "main allows direct pushes or merges without an approving review. Protect it on GitHub: agents run with a token that can push.",
  };
};
// The agent token check asks no real GitHub: it can push everywhere.
const tokenGh: Factory["agentTokenGh"] = async () => ({
  ok: true,
  stdout: "true\n",
  stderr: "",
});
for (const f of registry.factories) {
  const reload = f.reloadDefinition.bind(f);
  f.reloadDefinition = async () => {
    const result = await reload();
    if (result.ok && f.definition) prepare(f.definition);
    return result;
  };
  f.probeRepository = probe;
  f.agentTokenGh = tokenGh;
  await f.reloadDefinition();
}
if (!factory.definition || !harbor.definition)
  throw new Error("Missing fixture definition");

// Harbor's last rules check: two rules wait and one is applied. A new check
// there runs no model.
{
  // As its file lists it; the running fixture definition differs.
  const repo = (await readFactoryFile(harborDir))?.repositories[0] ?? "";
  const { id } = harbor.record!;
  const { rules } = store.repos;
  rules.finish(rules.start(id, "claude", "opus"), id, {
    costUsd: 0.42,
    needs: [{ repo, what: "uv" }],
    proposals: [
      {
        repo,
        field: "branchName",
        value: "{type:feat|fix}/{title}",
        evidence: [
          { note: "28 of the last 30 merged pull requests follow it" },
          { pr: 12 },
        ],
        strength: "strong",
        status: "applied",
      },
      {
        repo,
        field: "setup",
        value: ["uv sync", "npm ci"],
        evidence: [{ file: "tide/README.md", quote: "Run uv sync first" }],
        strength: "documented",
        status: "waiting",
      },
      {
        repo,
        field: "meta",
        value: true,
        evidence: [],
        strength: "guess",
        status: "waiting",
      },
    ],
  });
  if (harbor.rules)
    harbor.rules.start = () => ({ ok: false, reason: "Harbor is paused." });
}
if (registry.get("lighthouse")?.definition)
  throw new Error("The lighthouse definition must not load");
await registry.checkRepositories();
// A fresh backup, so the shell shows no stale-backup alert.
snapshot(store.db, { ...config.backup, reason: "smoke" });
const item = store.createItem({
  title: "Smoke test work item",
  request: "Verify legacy navigation",
  source: "manual",
  automation: "issue-labeled",
});
store.createRun({
  item_id: item.id,
  role: "agent",
  agent: "implement",
  agent_type: "IMPLEMENT",
  harness: "claude",
  model: null,
  session_id: null,
  input: "Smoke test run",
  status: "succeeded",
});
store.updateItem(item.id, { status: "waiting_human" });
// Two reviewed items, for root and dev, which share this server: each has a
// finished agent run to follow up, and a live foreman turn whose log the test
// appends to. A SMOKE_FINISH line ends the turn, as a harness exit would.
/**
 * Real clones of acme/widgets and acme/gadgets for an item, snapshotted
 * around a run: a shell edit in widgets, and a generated file in gadgets
 * large enough to truncate its diff.
 */
async function snapshotRun(itemId: number, runId: number) {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "ignore" });
  const repos = [];
  for (const name of ["widgets", "gadgets"]) {
    const { path, bare, objects } = repoPaths(config, itemId, "acme", name);
    await rm(path, { recursive: true, force: true });
    if (!existsSync(bare)) {
      const seed = mkdtempSync(join(tmpdir(), `nakara-smoke-${name}-`));
      writeFileSync(join(seed, "config.yaml"), "color: red\nsize: 2\n");
      git(seed, "init", "--quiet", "--initial-branch=main");
      git(seed, "add", ".");
      git(
        seed,
        "-c",
        "user.name=smoke",
        "-c",
        "user.email=smoke@example.com",
        "commit",
        "-qm",
        "init",
      );
      git(seed, "clone", "--bare", "--quiet", seed, bare);
      rmSync(seed, { recursive: true, force: true });
    }
    git(bare, "clone", "--quiet", "--shared", bare, path);
    repos.push({ slug: `acme/${name}`, path, bare, objects });
  }
  const started = await startSnapshots(repos);
  const [widgets, gadgets] = repos;
  execFileSync("bash", ["-c", "sed -i 's/red/blue/' config.yaml"], {
    cwd: widgets?.path,
  });
  writeFileSync(
    join(gadgets?.path ?? "", "generated.txt"),
    Array.from({ length: 20_000 }, (_, i) => `generated line ${i}`).join("\n"),
  );
  const ended = await endSnapshots(repos, started);
  store.setRunSnapshots(runId, ended);
  // As the agent runner does at the run's end: its diff next to its log.
  const logPath = logFile({ id: runId, item_id: itemId });
  writeFileSync(logPath, "");
  await recordDiff(logPath, ended, repos);
  store.finishRun(runId, {
    status: "succeeded",
    result: null,
    error: null,
    cost_usd: 0,
    num_turns: null,
    duration_ms: null,
    session_id: null,
    log_path: logPath,
  });
}
/** Where a run logs, as the runners write it: the only place the API serves logs from. */
function logFile(run: { id: number; item_id: number }) {
  const dir = join(internalDir(config.workDir, run.item_id), "logs");
  mkdirSync(dir, { recursive: true });
  return join(dir, `run-${run.id}.jsonl`);
}
for (const name of ["A", "B"]) {
  const live = store.createItem({
    title: `Smoke run ${name}`,
    request: "Stream a run log",
    source: "manual",
  });
  store.updateItem(live.id, { stage: "reviewing", review_count: 1 });
  const agentRun = store.createRun({
    item_id: live.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    session_id: "smoke-session-7f3ca91",
    input: "Build the smoke feature and open a draft PR.",
    status: "succeeded",
  });
  await snapshotRun(live.id, agentRun.id);
  const turn = store.createRun({
    item_id: live.id,
    role: "foreman",
    agent: "foreman",
    agent_type: "FOREMAN",
    harness: "claude",
    model: "opus",
    session_id: null,
    input: "## New work item",
    status: "running",
  });
  const logPath = logFile(turn);
  writeFileSync(
    logPath,
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Reading the request." }] } })}\n`,
  );
  store.markRunStarted(turn.id, logPath);
  watchFile(logPath, { interval: 100 }, () => {
    if (!readFileSync(logPath, "utf8").includes("SMOKE_FINISH")) return;
    unwatchFile(logPath);
    store.finishRun(turn.id, {
      status: "succeeded",
      result: "Dispatched implement.",
      error: null,
      cost_usd: 0.12,
      num_turns: 3,
      duration_ms: 42_000,
      session_id: "smoke-foreman",
      log_path: logPath,
    });
  });
}
const review = store.createRun({
  item_id: item.id,
  role: "agent",
  agent: "review",
  agent_type: "REVIEW",
  harness: "claude",
  model: "opus",
  session_id: null,
  input: "Smoke test review",
  status: "running",
});
store.finishRun(review.id, {
  status: "failed",
  result: null,
  error: "Smoke test failure",
  cost_usd: 0.42,
  num_turns: 1,
  duration_ms: 65_000,
  session_id: null,
  log_path: null,
});
const live = store.createItem({
  title: "Live run item",
  request: "Show a live duration",
  source: "manual",
});
// A foreman turn shows a running run without taking an agent slot.
store.createRun({
  item_id: live.id,
  role: "foreman",
  agent: "foreman",
  agent_type: "FOREMAN",
  harness: "claude",
  model: "sonnet",
  session_id: null,
  input: "Smoke test turn",
  status: "running",
});
// One item per Activity stage group, source and needs-you state.
const spec = store.createItem({
  title: "Support month and day names in cron",
  request:
    "Support JAN–DEC and SUN–SAT in schedule cron so automations read naturally.",
  requester: "alwisofwan1",
  source: "github",
  sourceUrl: "https://github.com/alwisofwan1/nakara/issues/5",
});
store.updateItem(spec.id, {
  stage: "planning",
  status: "waiting_human",
  spec_state: "awaiting_approval",
  cost_usd: 1.12,
});
// The Work Item mockup: a conversation with run cards and a pending spec.
store.addMessage(
  spec.id,
  "factory",
  "Picked up the issue. Triage first, then a spec for your approval before any code changes.",
);
for (const [agent, type, result] of [
  [
    "triage",
    "TRIAGE",
    "Names are not supported today; parseCron throws on MON. Small, single file.",
  ],
  [
    "spec",
    "SPEC",
    "Draft spec PR #12: names in month and day-of-week fields, case-insensitive.",
  ],
] as const) {
  const run = store.createRun({
    item_id: spec.id,
    role: "agent",
    agent,
    agent_type: type,
    harness: "claude",
    model: "opus",
    session_id: null,
    input: "Fixture",
    status: "running",
  });
  store.finishRun(run.id, {
    status: "succeeded",
    result,
    error: null,
    cost_usd: 0.48,
    num_turns: 4,
    duration_ms: 245_000,
    session_id: null,
    log_path: null,
  });
}
store.addApproval(
  spec.id,
  "spec",
  "Approve the spec",
  "https://github.com/alwisofwan1/nakara/pull/12",
);
const building = store.createItem({
  title: "Daily digest of open work in Telegram",
  request: "Building fixture",
  source: "telegram",
});
store.updateItem(building.id, { stage: "building", cost_usd: 0.31 });
store.createRun({
  item_id: building.id,
  role: "agent",
  agent: "implement",
  agent_type: "IMPLEMENT",
  harness: "claude",
  model: null,
  session_id: null,
  input: "Smoke test run",
  // Queued or running runs would be dispatched or occupy a slot.
  status: "succeeded",
});
const done = store.createItem({
  title: "Weekly health check",
  request: "Complete fixture",
  source: "schedule",
  automation: "weekly-health-check",
});
store.updateItem(done.id, {
  stage: "complete",
  status: "done",
  review_count: 1,
});
// Two running turns. The Stop run smoke test stops the first (run 11): no
// process runs it here, so it ends at once. Later run ids count on both.
for (const name of ["A", "B"]) {
  const stoppable = store.createItem({
    title: `Stop run ${name}`,
    request: "Stop a running run",
    source: "manual",
  });
  const turn = store.createRun({
    item_id: stoppable.id,
    role: "foreman",
    agent: "foreman",
    agent_type: "FOREMAN",
    harness: "claude",
    model: "opus",
    session_id: null,
    input: "## New work item",
    status: "running",
  });
  const logPath = logFile(turn);
  writeFileSync(
    logPath,
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Dispatching implement." }] } })}\n`,
  );
  store.markRunStarted(turn.id, logPath);
}
// The complete item's review, after the Stop run turns so their ids stay put.
const doneReview = store.createRun({
  item_id: done.id,
  role: "agent",
  agent: "review",
  agent_type: "REVIEW",
  harness: "claude",
  model: null,
  session_id: null,
  input: "Review the PR",
  status: "running",
});
store.finishRun(doneReview.id, {
  status: "succeeded",
  result: "Verdict: accepted",
  error: null,
  cost_usd: 0,
  num_turns: 1,
  duration_ms: 1000,
  session_id: null,
  log_path: null,
  review_verdict: "accepted",
});
// Inbox: a ready PR, plus specs and a question to act on per project name.
// Only root's are used while no test that acts on them is tagged for the others.
const handoff = store.createItem({
  title: "Dashboard card for cost per merged PR",
  request: "PR fixture",
  source: "manual",
});
store.updateItem(handoff.id, {
  stage: "handoff",
  status: "waiting_human",
  pr_url: "https://github.com/alwisofwan1/nakara/pull/10",
  cost_usd: 2.4,
});
// The PR is fixture data: the poller must not ask GitHub about it.
store.itemsWithOpenPr = () => [];
for (const project of ["root", "proxy", "dev"]) {
  for (const decision of ["approve", "reject"]) {
    const spec = store.createItem({
      title: `Cron spec to ${decision} (${project})`,
      request: "Spec fixture",
      source: "manual",
    });
    store.updateItem(spec.id, {
      stage: "planning",
      status: "waiting_human",
      spec_state: "awaiting_approval",
    });
    store.addMessage(spec.id, "factory", "Spec ready for approval.");
    store.addApproval(
      spec.id,
      "spec",
      "parseCron accepts JAN–DEC and SUN–SAT in the month and day-of-week fields.",
      "https://github.com/alwisofwan1/nakara/pull/12",
    );
  }
  const question = store.createItem({
    title: `Digest question (${project})`,
    request: "Question fixture",
    source: "manual",
  });
  store.updateItem(question.id, { stage: "planning", status: "waiting_human" });
  // Written as a Foreman writes: links, code, bold and numbered steps.
  const ask = [
    "The digest cannot go out yet: [PR #266](https://github.com/acme/widgets/pull/266) waits for a token with the `workflow` scope.",
    "To allow it:\n1. Open https://github.com/settings/personal-access-tokens and pick the token in `NAKARA_AGENT_GH_TOKEN`.\n2. Under **Repository permissions**, set **Workflows** to **Read and write**.\n3. Click **Update**, not **Regenerate**, so its value stays the same.",
    "```sh\ngh auth status --hostname github.com\n```",
    "See https://github.com/acme/widgets/issues/41 for the history.",
    "Which time should the digest go out, and only on weekdays?",
  ].join("\n\n");
  store.addMessage(question.id, "factory", ask);
  store.addApproval(question.id, "question", ask, null, [
    "09:00 UTC on weekdays",
    "17:00 UTC every day",
  ]);
}
// One item per remaining Work Item action card.
const question = store.createItem({
  title: "Retry the last agent",
  request: "Question fixture",
  source: "manual",
});
store.updateItem(question.id, { stage: "triage", status: "waiting_human" });
store.addApproval(
  question.id,
  "question",
  "If the last run was the reviewer, should retry re-run review or go back to implement?",
  null,
);
const verifying = store.createItem({
  title: "Verify the retry flow",
  request: "Live fixture",
  source: "manual",
});
store.updateItem(verifying.id, { stage: "building", cost_usd: 0.9 });
// A running agent run: it occupies one slot, and its log tails into the card.
const verifyRun = store.createRun({
  item_id: verifying.id,
  role: "agent",
  agent: "verify",
  agent_type: "VERIFY",
  harness: "codex",
  model: null,
  session_id: null,
  input: "Verify the retry flow",
  status: "running",
});
const verifyLog = logFile(verifyRun);
writeFileSync(
  verifyLog,
  ["$ npm test -- src/web", "✓ items.test.ts (12)", "✓ retry.test.ts (4)"]
    .map((text) =>
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text }] },
      }),
    )
    .join("\n")
    .concat("\n"),
);
store.markRunStarted(verifyRun.id, verifyLog);
const retry = store.createItem({
  title: "Retry failed work items",
  request: "Handoff fixture",
  source: "github",
  sourceUrl: "https://github.com/acme/widgets/issues/23",
  repo: "acme/widgets",
});
store.updateItem(retry.id, {
  stage: "handoff",
  pr_url: "https://github.com/acme/widgets/pull/14",
  review_count: 1,
  cost_usd: 3.4,
});
const exhausted = store.createItem({
  title: "Budget exhausted item",
  request: "Failed fixture",
  source: "manual",
  budgetUsd: 15,
});
store.updateItem(exhausted.id, { stage: "building", cost_usd: 15 });
store.addMessage(
  exhausted.id,
  "factory",
  "Budget exhausted after 2 revisions. Raise the budget to let the foreman continue.",
);
// A codex item that spent nothing and stopped at its run limit.
const looping = store.createItem({
  title: "Run limit item",
  request: "Run limit fixture",
  source: "manual",
});
store.updateItem(looping.id, {
  stage: "building",
  status: "paused",
  cost_usd: 0,
  run_count: 50,
  max_runs: 50,
});
store.addMessage(
  looping.id,
  "factory",
  "Run limit reached (50 of 50 runs, foreman turns and failed runs included). Press Raise run limit on the work item to continue, or cancel it.",
);
const cancelled = store.createItem({
  title: "Cancelled item",
  request: "Cancelled fixture",
  source: "manual",
});
store.updateItem(cancelled.id, { stage: "cancelled", status: "done" });
// A run a restart cut short, recovered as at startup: interrupted, with a
// queued run that resumes it in its session (pump never starts it here).
const restarted = store.createItem({
  title: "Interrupted by a restart",
  request: "Interrupted fixture",
  source: "manual",
});
store.updateItem(restarted.id, { stage: "building", cost_usd: 1.8 });
const cut = store.createRun({
  item_id: restarted.id,
  role: "agent",
  agent: "implement",
  agent_type: "IMPLEMENT",
  harness: "claude",
  model: "opus",
  session_id: "smoke-session-4b21e07",
  input: "Build the restart fixture and open a draft PR.",
  status: "running",
});
store.transaction(() =>
  store.interruptRun(
    cut.id,
    {
      result: null,
      cost_usd: 0,
      num_turns: null,
      duration_ms: 95_000,
      session_id: null,
    },
    "Nakara restarted while this run was in progress.",
  ),
);
// Harbor's work, created last so the default factory's item and run ids stay
// as the other specs expect: a question in the Inbox and a finished run.
const harborQuestion = store.createItem({
  title: "Harbor berth schedule question",
  request: "Question fixture",
  source: "manual",
  factoryId: harbor.record?.id,
});
// Its Foreman proposed a rule too.
store.repos.rules.propose(harborQuestion.factory_id, harborQuestion.id, {
  repo: (await readFactoryFile(harborDir))?.repositories[0] ?? "",
  field: "baseBranch",
  value: "release",
  reason: "The release notes come from there.",
});
store.updateItem(harborQuestion.id, {
  stage: "planning",
  status: "waiting_human",
});
store.addApproval(
  harborQuestion.id,
  "question",
  "Should berth slots be bookable a week ahead?",
  null,
);
const harborWork = store.createItem({
  title: "Harbor tide table import",
  request: "Run fixture",
  source: "manual",
  factoryId: harbor.record?.id,
});
store.updateItem(harborWork.id, { stage: "building", cost_usd: 0.6 });
const harborRun = store.createRun({
  item_id: harborWork.id,
  role: "agent",
  agent: "implement",
  agent_type: "IMPLEMENT",
  harness: "claude",
  model: "opus",
  session_id: null,
  input: "Import the tide tables",
  status: "running",
});
// Lessons its agents follow, one of them repeated (the Lessons page).
for (const { lines, mistake, suggestCheck } of [
  {
    lines: [
      "Send the revision returned by the last save, never the one from a query that is still refetching.",
      "Add a test that saves twice in a row and asserts the second save succeeds.",
    ],
    mistake: "A quick second save sent an old revision and was refused.",
    suggestCheck: true,
  },
  {
    lines: [
      "A held revision may be replaced only by one fetched after that save returned.",
    ],
    mistake: "A stale refetch replaced the revision of the last save.",
    suggestCheck: false,
  },
  {
    lines: [
      "Test the shown and hidden cases of every UI condition in web/.",
      "An API test of the data the UI reads does not count.",
    ],
    mistake: "A UI warning was tested only through its API.",
    suggestCheck: false,
  },
]) {
  const id = store.addLearning(harborWork.id, harborRun.id, {
    lines,
    mistake,
    suggestCheck,
  });
  if (id !== null) store.resolveLearning(id, "approved", {});
}
store.addRecurrences([3], harborWork.factory_id);
// A run without snapshots whose log records an edit: its Diff tab falls back to the log.
const harborLog = logFile(harborRun);
writeFileSync(
  harborLog,
  `${JSON.stringify({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          name: "Edit",
          input: {
            file_path: "src/tides.ts",
            old_string: 'const source = "csv";',
            new_string: 'const source = "noaa";',
          },
        },
      ],
    },
  })}\n`,
);
store.finishRun(harborRun.id, {
  status: "succeeded",
  result: "Imported.",
  error: null,
  cost_usd: 0.6,
  num_turns: 3,
  duration_ms: 75_000,
  session_id: null,
  log_path: harborLog,
});
// A Conversation in the default factory's Threads (#143), answered.
const defaultTalk = store.repos.conversations.start(
  factory.record?.id ?? null,
  "What is blocked right now?",
).conversation;
const defaultTurn = store.repos.runs.createConversationTurn({
  conversation_id: defaultTalk.id,
  factory_id: factory.record?.id ?? 0,
  agent: "foreman",
  harness: "claude",
  model: null,
  input: "What is blocked right now?",
  session_id: null,
});
store.repos.runs.finishRun(defaultTurn.id, {
  status: "succeeded",
  result: "Nothing is blocked.",
  error: null,
  cost_usd: 0.02,
  num_turns: 1,
  duration_ms: 2_000,
  session_id: null,
  log_path: null,
});
store.repos.conversations.addMessage(defaultTalk.id, {
  author: "foreman",
  factoryId: factory.record?.id ?? 0,
  runId: defaultTurn.id,
  body: "Nothing is blocked.",
  meta: { tools: { mcp__nakara__factory_status: 1 }, costUsd: 0.02 },
});
// A daily digest in Home (#146): the report of every factory, at seeding.
store.repos.conversations.post(null, "Daily digest · Mon 14 Dec", {
  body: "Daily digest",
  meta: { report: readReport(store, {}, new Date()) },
});
// A Conversation whose answer offers a Work Item (#145), and one that does not.
const offerTalk = store.repos.conversations.start(
  factory.record?.id ?? null,
  "Imports keep failing overnight",
).conversation;
const offerTurn = store.repos.runs.createConversationTurn({
  conversation_id: offerTalk.id,
  factory_id: factory.record?.id ?? 0,
  agent: "foreman",
  harness: "claude",
  model: null,
  input: "Imports keep failing overnight",
  session_id: null,
});
store.repos.runs.finishRun(offerTurn.id, {
  status: "succeeded",
  result: "Retry them.",
  error: null,
  cost_usd: 0.03,
  num_turns: 1,
  duration_ms: 1_000,
  session_id: null,
  log_path: null,
});
store.repos.conversations.addMessage(offerTalk.id, {
  author: "foreman",
  factoryId: factory.record?.id ?? 0,
  runId: offerTurn.id,
  body: "The tide import drops a file when NOAA times out. Retrying twice would fix it.",
  meta: {
    tools: { Read: 2 },
    costUsd: 0.03,
    offer: {
      title: "Retry the tide import on timeouts",
      repository: "acme/widgets",
      summary:
        "The tide import drops a file when NOAA times out. Retry it twice, with backoff, before giving up.",
    },
  },
});
// A Conversation whose answer offers actions: one to undo, one permanent.
const greeting = (title: string, archived: boolean) => {
  const { id } = store.repos.conversations.start(quarry.id, title).conversation;
  if (archived) store.repos.conversations.archive(id);
  // biome-ignore lint/style/noNonNullAssertion: Started just above.
  const c = store.repos.conversations.conversation(id)!;
  return {
    id,
    title,
    lastMessageId: c.last_message_id,
    archivedAt: c.archived_at,
  };
};
const cleanUp = store.repos.conversations.start(
  quarry.id,
  "Clean up what is unused",
).conversation;
const cleanUpTurn = store.repos.runs.createConversationTurn({
  conversation_id: cleanUp.id,
  factory_id: quarry.id,
  agent: "foreman",
  harness: "claude",
  model: null,
  input: "Clean up what is unused",
  session_id: null,
});
store.repos.runs.finishRun(cleanUpTurn.id, {
  status: "succeeded",
  result: "Two actions.",
  error: null,
  cost_usd: 0.02,
  num_turns: 1,
  duration_ms: 1_000,
  session_id: null,
  log_path: null,
});
store.repos.conversations.addMessage(cleanUp.id, {
  author: "foreman",
  factoryId: quarry.id,
  runId: cleanUpTurn.id,
  body: "Three greetings are not in use. Two are archived already; one is still in the feed.",
  meta: {
    actions: [
      {
        kind: "delete_conversations",
        conversations: [greeting("Old hello", true), greeting("Old hi", true)],
        reason: "Only greetings, archived, with no decision in them.",
      },
      {
        kind: "archive_conversations",
        conversations: [greeting("Hello again", false)],
        reason: "A greeting with nothing left open.",
      },
    ],
  },
});
// A Conversation whose answer offers Linked Work Items across factories (#148).
const linkedTalk = store.repos.conversations.start(
  factory.record?.id ?? null,
  "Balances in harbor",
).conversation;
const linkedTurn = store.repos.runs.createConversationTurn({
  conversation_id: linkedTalk.id,
  factory_id: factory.record?.id ?? 0,
  agent: "foreman",
  harness: "claude",
  model: null,
  input: "Balances in harbor",
  session_id: null,
});
store.repos.runs.finishRun(linkedTurn.id, {
  status: "succeeded",
  result: "Linked.",
  error: null,
  cost_usd: 0.02,
  num_turns: 1,
  duration_ms: 1_000,
  session_id: null,
  log_path: null,
});
store.repos.conversations.addMessage(linkedTalk.id, {
  author: "foreman",
  factoryId: factory.record?.id ?? 0,
  runId: linkedTurn.id,
  body: "Harbor needs the balances API first; then it can show them.",
  meta: {
    offer: {
      title: "Expose the balances API",
      factory: "default",
      repository: "acme/widgets",
      summary: "Add GET /balances.",
      waiting: [
        {
          title: "Show balances in harbor",
          factory: "harbor",
          repository: null,
          summary: "Read GET /balances and show it.",
        },
      ],
    },
  },
});
// One whose answer offers a graph of 8 (#46), with the longest titles there are.
const graphTalk = store.repos.conversations.start(
  factory.record?.id ?? null,
  "Split the ledger into parts",
).conversation;
const graphTurn = store.repos.runs.createConversationTurn({
  conversation_id: graphTalk.id,
  factory_id: factory.record?.id ?? 0,
  agent: "foreman",
  harness: "claude",
  model: null,
  input: "Split the ledger into parts",
  session_id: null,
});
store.repos.runs.finishRun(graphTurn.id, {
  status: "succeeded",
  result: "Eight parts.",
  error: null,
  cost_usd: 0.02,
  num_turns: 1,
  duration_ms: 1_000,
  session_id: null,
  log_path: null,
});
const longTitle = (start: string) =>
  `${start} of the ledger ${"with every balance it must show ".repeat(8)}`
    .slice(0, 199)
    .trimEnd()
    .padEnd(200, ".");
const graphPart = (title: string, waitsFor: number[], slug = "default") => ({
  title,
  factory: slug,
  repository: slug === "default" ? "acme/widgets" : null,
  summary: "One part of the ledger.",
  waitsFor,
});
const { waitsFor: _none, ...graphFirst } = graphPart(longTitle("Schema"), []);
store.repos.conversations.addMessage(graphTalk.id, {
  author: "foreman",
  factoryId: factory.record?.id ?? 0,
  runId: graphTurn.id,
  body: "Eight parts. The schema and the notes touch different files, so they start together.",
  meta: {
    offer: {
      ...graphFirst,
      waiting: [
        graphPart(longTitle("Merged part"), [1]),
        graphPart(longTitle("Open part"), [1]),
        // One long word.
        graphPart("Unbroken".repeat(25), [1], "harbor"),
        graphPart(longTitle("Release notes"), []),
        graphPart(longTitle("Notes index"), [5]),
        graphPart(longTitle("Import"), [2, 3], "harbor"),
        graphPart(longTitle("Last part"), [2, 3, 4]),
      ],
    },
  },
});
// A Conversation with one answered turn (#142): on the Runs page and its run page.
const harborTalk = store.repos.conversations.start(
  harbor.record?.id ?? null,
  "Which tide sources are imported?",
).conversation;
const harborTurn = store.repos.runs.createConversationTurn({
  conversation_id: harborTalk.id,
  factory_id: harbor.record?.id ?? 0,
  agent: "foreman",
  harness: "claude",
  model: null,
  input: "Which tide sources are imported?",
  session_id: null,
});
store.repos.runs.finishRun(harborTurn.id, {
  status: "succeeded",
  result: `NOAA only, since run #${harborRun.id}.`,
  error: null,
  cost_usd: 0.12,
  num_turns: 2,
  duration_ms: 4_000,
  session_id: null,
  log_path: null,
});
store.repos.conversations.addMessage(harborTalk.id, {
  author: "foreman",
  factoryId: harbor.record?.id ?? 0,
  runId: harborTurn.id,
  body: "NOAA only.",
});
// A second question whose answer the Operator stopped part-way (#144).
store.repos.conversations.addMessage(harborTalk.id, {
  author: "operator",
  body: "And the others?",
});
store.repos.conversations.addMessage(harborTalk.id, {
  author: "foreman",
  factoryId: harbor.record?.id ?? 0,
  runId: harborTurn.id,
  body: "Only NOAA so far",
  meta: { tools: {}, costUsd: 0.01, stopped: true },
});
// Quarry's active item, which keeps it from being deleted until it is cancelled.
store.createItem({
  title: "Quarry gravel survey",
  request: "Settings fixture",
  source: "manual",
  factoryId: quarry.id,
});
// The New factory wizard's gh, offline: logged in, one organization, and an
// agent token that can't see acme/gadgets.
const wizardRepos: Record<string, object[]> = {
  "smoke-operator": [
    {
      nameWithOwner: "smoke-operator/dotfiles",
      isPrivate: false,
      primaryLanguage: { name: "Shell" },
      updatedAt: "2026-09-01T00:00:00Z",
    },
  ],
  acme: ["widgets", "gadgets", "sprockets"].map((name, index) => ({
    nameWithOwner: `acme/${name}`,
    isPrivate: index < 2,
    primaryLanguage: index === 0 ? { name: "TypeScript" } : null,
    updatedAt: new Date(Date.now() - (index + 1) * 3_600_000).toISOString(),
  })),
};
// Creating a factory: its "-api" repository already has the label, and its
// first clone fails, so Retry has a failed step to resume.
const wizardGh: Gh = async (args) => {
  const done = (stdout: string) => ({ ok: true, stdout, stderr: "" });
  if (args[0] === "label")
    return args[4]?.endsWith("-api")
      ? {
          ok: false,
          stdout: "",
          stderr: `label with name "${args[2]}" already exists; use \`--force\` to update its color and description`,
        }
      : done("");
  if (args[0] === "repo" && args[1] === "clone") {
    await mkdir(join(args[3] ?? "", ".git"), { recursive: true });
    return done("");
  }
  if (args[0] === "auth")
    return done(
      "github.com\n  ✓ Logged in to github.com account smoke-operator (keyring)\n  - Token scopes: 'repo', 'read:org'\n",
    );
  if (args[1] === "user/orgs") return done("acme\n");
  if (args[0] === "repo")
    return done(JSON.stringify(wizardRepos[args[2] ?? ""] ?? []));
  return args[1] === "repos/acme/gadgets"
    ? { ok: false, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
    : done("true\n");
};
const failedOnce = new Set<string>();
const wizardClone = async (_cache: string, owner: string, name: string) => {
  const repo = `${owner}/${name}`;
  if (name.endsWith("-api") && !failedOnce.has(repo)) {
    failedOnce.add(repo);
    throw Object.assign(new Error("Command failed: gh repo clone"), {
      stderr: `fatal: unable to access \x27https://github.com/${repo}.git/\x27: Could not resolve host: github.com`,
    });
  }
};
// The Warp examples, offline: the default example only.
const wizardWarp = async (dest: string) => {
  const example = join(dest, "examples", "00-warp-default-agents");
  await cp("factory", example, { recursive: true });
  await rm(join(example, "automations"), { recursive: true, force: true });
  await writeFile(join(dest, "LICENSE"), "MIT License\n");
};
// A factory the wizard creates starts no work and checks its repositories offline.
// Best-of-N (#23), made last so the run ids above stay fixed: two attempts ended, waiting for the pick. Paused, so
// nothing wakes; the card is only looked at, never picked from.
const best = store.createItem({
  title: "Pick between attempts",
  request: "Attempts fixture",
  source: "manual",
  attempts: 3,
});
store.updateItem(best.id, { stage: "building", status: "paused" });
store.repos.attempts.open(
  best.id,
  [1, 2, 3].map((k) => `nakara/${best.id}-pick-between-attempts-a${k}`),
);
for (const k of [1, 2, 3]) {
  const run = store.createRun({
    item_id: best.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    session_id: null,
    input: "Attempt",
    status: "succeeded",
    attempt: k,
  });
  store.db
    .prepare("UPDATE runs SET cost_usd = ? WHERE id = ?")
    .run(0.4 * k, run.id);
}
store.repos.attempts.update(best.id, 1, {
  status: "reported",
  repo: "acme/widgets",
  head: "1111111aaaa",
  verify: JSON.stringify({ status: "passed", commands: [] }),
  diff_stat: "3 files changed, 42 insertions(+), 5 deletions(-)",
});
store.repos.attempts.update(best.id, 2, {
  status: "reported",
  repo: "acme/widgets",
  head: "2222222bbbb",
  verify: JSON.stringify({
    status: "failed",
    failed: "npm test",
    commands: [],
  }),
  diff_stat: "1 file changed, 7 insertions(+)",
});
store.repos.attempts.update(best.id, 3, {
  status: "out",
  reason: "it pushed no branch `nakara/x-a3`",
});
// Lighthouse's feed history (#234): 60 Conversations, one every 6 hours back
// from now, more than one timeline page. Made last, so the ids above stay.
for (let n = 60; n >= 1; n--) {
  const { conversation } = store.repos.conversations.start(
    lighthouse.id,
    `Lighthouse log ${n}`,
  );
  store.db
    .prepare("UPDATE conversations SET created_at = ? WHERE id = ?")
    .run(
      new Date(Date.now() - n * 6 * 3_600_000).toISOString(),
      conversation.id,
    );
}
registry.onAdded((created) => {
  created.pump = async () => {};
  created.probeRepository = probe;
  created.agentTokenGh = tokenGh;
});
// The registry is never started, so its scheduler starts no work either.
// No GitHub (#178): the open-PR lists and the quota are fixture data too.
const poller = new GithubPoller(registry.factories, undefined, {
  listPullRequests: async () => [],
  readQuota: async () => {
    throw new Error("No GitHub in the browser fixture.");
  },
});
poller.start(1);
const server = serve({
  fetch: createApp(
    registry,
    poller,
    config,
    "smoke-token",
    async () => ({
      title: "feat: retry failed work items",
      headRefName: "nakara/item-23",
      headRefOid: "9f3c2a1d4e5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d",
      baseRefName: "main",
      additions: 184,
      deletions: 22,
      statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    }),
    {
      gh: wizardGh,
      env: { NAKARA_AGENT_GH_TOKEN: "github_pat_smoke" },
      scaffold: { cloneWarpExamples: wizardWarp },
      clone: wizardClone,
    },
  ).fetch,
  hostname: "127.0.0.1",
  port: config.port,
});
// Node closes an idle keep-alive socket after 5s, which races a test's
// request reusing it (ECONNRESET); the test client closes its own first.
if ("keepAliveTimeout" in server) server.keepAliveTimeout = 65_000;
const stop = () => {
  poller.stop();
  server.close();
  store.db.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
