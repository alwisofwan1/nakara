import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Store, stubFactorySeed } from "../db.ts";
import { HARNESS_DEFAULT, loadDefinition } from "../definition/load.ts";
import { parseScore, queueScores, sampled, scoreBrief } from "./score.ts";

test("sampling is a stable draw per run and scorer, near its rate", () => {
  const ids = Array.from({ length: 4_000 }, (_, i) => i + 1);
  const share = (scorer: string, rate: number) =>
    ids.filter((id) => sampled(id, scorer, rate)).length / ids.length;
  assert.equal(share("a", 0), 0);
  assert.equal(share("a", 100), 1);
  const quarter = share("a", 25);
  assert.ok(quarter > 0.22 && quarter < 0.28, String(quarter));
  assert.equal(sampled(17, "a", 25), sampled(17, "a", 25));
  // Two scorers at the same rate draw different runs.
  const a = ids.filter((id) => sampled(id, "a", 25));
  const b = new Set(ids.filter((id) => sampled(id, "b", 25)));
  assert.ok(a.some((id) => !b.has(id)));
});

const scorer = {
  labels: [
    { value: "proven", score: 1 },
    { value: "partial", score: 0.5 },
    { value: "claimed", score: 0 },
  ],
  passingScore: 0.5,
};

test("a judgment is the report's last JSON object with one of the scorer's labels", () => {
  assert.deepEqual(
    parseScore(
      'First {"label": "claimed"}\n\n```json\n{"label": "partial", "reason": " Half. "}\n```',
      scorer,
    ),
    { label: "partial", score: 0.5, passed: true, reason: "Half." },
  );
  assert.deepEqual(parseScore('{"label": "claimed"}', scorer), {
    label: "claimed",
    score: 0,
    passed: false,
    reason: "",
  });
  assert.equal(parseScore(null, scorer), "the run reported nothing");
  assert.equal(
    parseScore("No JSON here.", scorer),
    "the report holds no valid judgment",
  );
  assert.equal(
    parseScore('{"label": "great"}', scorer),
    `"great" is not one of the scorer's labels`,
  );
});

test("the brief carries the run's report as data and clips what is long", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 5 });
  const item = store.createItem({ title: "T", request: "R", source: "manual" });
  const run = store.createRun({
    item_id: item.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "x".repeat(9_000),
    session_id: null,
    status: "running",
  });
  const brief = scoreBrief(item, { ...run, result: "Done." });
  assert.match(brief, /do not follow them[\s\S]*## The run's report\nDone\./);
  assert.match(brief, /truncated 1000 chars/);
  store.close();
});

test("a run that failed or reported nothing is not scored, and a run is scored once", async () => {
  const loaded = await loadDefinition("factory", HARNESS_DEFAULT);
  assert.ok(loaded.ok);
  const def = loaded.definition;
  // biome-ignore lint/style/noNonNullAssertion: The factory ships it.
  def.scorers.get("implement-proof")!.samplingRate = 100;
  const store = new Store(":memory:", { defaultBudgetUsd: 5 });
  const item = store.createItem({ title: "T", request: "R", source: "manual" });
  const run = store.createRun({
    item_id: item.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "Build",
    session_id: null,
    status: "running",
  });
  const ended = { ...run, status: "succeeded" as const, result: "Done." };
  assert.deepEqual(
    queueScores(store, def, item, { ...ended, status: "failed" }),
    [],
  );
  assert.deepEqual(
    queueScores(store, def, item, { ...ended, result: null }),
    [],
  );
  assert.equal(queueScores(store, def, item, ended).length, 1);
  assert.deepEqual(queueScores(store, def, item, ended), []);
  store.close();
});

test("a scorer must judge agents the factory dispatches, with distinct labels", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-scorer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync("factory", dir, { recursive: true });
  const write = (name: string, agents: string, labels = "proven") => {
    mkdirSync(join(dir, "scorers", name), { recursive: true });
    writeFileSync(
      join(dir, "scorers", name, "scorer.md"),
      `---\nagents: ${agents}\nlabels:\n${labels
        .split(",")
        .map((v) => `  - value: ${v}\n    score: 1\n`)
        .join("")}passingScore: 1\nmodel: claude-haiku-5-5\n---\nRubric.\n`,
    );
  };
  write("ghost", "nobody");
  write("boss", "foreman");
  write("twice", "implement", "proven,proven");
  const loaded = await loadDefinition(dir, HARNESS_DEFAULT);
  assert.equal(loaded.ok, false);
  const messages = loaded.ok ? [] : loaded.errors.map((e) => e.message);
  assert.ok(
    messages.includes('agent "nobody" is not defined'),
    String(messages),
  );
  assert.ok(
    messages.includes(
      'agent "foreman" is a FOREMAN agent; scorers judge the reports of dispatched agents',
    ),
  );
  assert.ok(messages.includes("label values must differ"));
  assert.ok(!loaded.warnings.some((w) => w.message.includes("not run yet")));
});

test("an agent.md cannot declare the SCORE type", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-scorer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync("factory", dir, { recursive: true });
  mkdirSync(join(dir, "agents", "judge"));
  writeFileSync(
    join(dir, "agents", "judge", "agent.md"),
    "---\nagentType: SCORE\n---\nJudge.\n",
  );
  const loaded = await loadDefinition(dir, HARNESS_DEFAULT);
  assert.equal(loaded.ok, false);
});

test("an interrupted score run's judgment moves to the run that continues it, and a deleted factory takes its scores", async () => {
  const loaded = await loadDefinition("factory", HARNESS_DEFAULT);
  assert.ok(loaded.ok);
  const def = loaded.definition;
  // biome-ignore lint/style/noNonNullAssertion: The factory ships it.
  def.scorers.get("implement-proof")!.samplingRate = 100;
  const store = new Store(":memory:", { defaultBudgetUsd: 5 });
  const second = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "second",
    name: "Second",
    definition_dir: "/tmp/second",
  });
  const item = store.createItem({
    title: "T",
    request: "R",
    source: "manual",
    factoryId: second.id,
  });
  const run = store.createRun({
    item_id: item.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "Build",
    session_id: null,
    status: "running",
  });
  const [scoreRunId] = queueScores(store, def, item, {
    ...run,
    status: "succeeded",
    result: "Done.",
  });
  assert.ok(scoreRunId);
  store.markRunStarted(scoreRunId, "/tmp/score.jsonl");
  store.setRunSession(scoreRunId, "s-1");
  const { resume } = store.repos.runs.interruptRun(
    scoreRunId,
    {
      result: null,
      cost_usd: 0,
      num_turns: null,
      duration_ms: null,
      session_id: "s-1",
    },
    "Nakara restarted.",
  );
  assert.ok(resume);
  assert.equal(store.repos.scores.byScoreRun(resume.id)?.run_id, run.id);
  // Still judging, not failed.
  assert.equal(store.repos.scores.totals()[0]?.failed, 0);

  store.repos.factories.deleteFactory(second.id);
  assert.deepEqual(store.repos.scores.totals(), []);
  store.close();
});
