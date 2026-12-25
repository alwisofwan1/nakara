import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";

import { Store } from "../db.ts";
import { attemptsState } from "../db/attempts.ts";
import {
  applyPick,
  eligible,
  endAttempt,
  PICK_AGENT,
  parsePick,
  pickAttempt,
} from "./attempts.ts";
import { workBranch } from "../domain/repository-plan.ts";

const verify = (status: "passed" | "failed") => ({
  status,
  commands: [],
  failed: status === "failed" ? "npm test" : undefined,
  repo: "acme/widgets",
  head: "h",
  runId: 1,
});

/** An item whose three attempts ran: each run ended with a session; no attempt is recorded as ended yet. */
function setup(t: TestContext) {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const item = store.createItem({
    title: "Widgets",
    request: "R",
    source: "manual",
    attempts: 3,
  });
  store.repos.attempts.open(
    item.id,
    [1, 2, 3].map((k) => workBranch(item, k) ?? ""),
  );
  const runs = [1, 2, 3].map((k) => {
    const run = store.createRun({
      item_id: item.id,
      role: "agent",
      agent: "implement",
      agent_type: "IMPLEMENT",
      harness: "claude",
      model: null,
      session_id: null,
      status: "queued",
      input: "Build it",
      attempt: k,
    });
    store.finishRun(run.id, {
      status: "succeeded",
      result: `Report ${k}`,
      error: null,
      cost_usd: 0.5,
      num_turns: 1,
      duration_ms: 1,
      session_id: `s-${k}`,
      log_path: null,
    });
    return run;
  });
  const report = (k: number, status: "passed" | "failed" = "passed") =>
    endAttempt(
      store,
      { item_id: item.id, attempt: k },
      {
        status: "reported",
        repo: "acme/widgets",
        head: `head${k}`,
        verify: verify(status),
      },
    );
  const queued = () =>
    store.runs(item.id).filter((r) => r.status === "queued" && !r.attempt);
  const followUps = () =>
    store
      .runs(item.id)
      .filter(
        (r) => r.attempt && r.input.startsWith("Your attempt was picked"),
      );
  const status = () => store.repos.attempts.of(item.id).map((a) => a.status);
  return { store, item, runs, report, queued, followUps, status };
}

test("parsePick reads the picked attempt and the reason", () => {
  assert.deepEqual(parsePick("Pick: a2\nIt is the smallest."), {
    attempt: 2,
    reason: "It is the smallest.",
  });
  assert.deepEqual(parsePick("**Pick:** attempt 3 — clean"), {
    attempt: 3,
    reason: "— clean",
  });
  assert.equal(parsePick("Pick: 1")?.attempt, 1);
  assert.equal(parsePick("I like a2"), null);
  assert.equal(parsePick(null), null);
});

test("once every attempt ended, several with work queue a PICK run; the Foreman hears nothing yet", (t) => {
  const { store, item, report, queued } = setup(t);
  report(1);
  report(2);
  assert.deepEqual(queued(), []);
  endAttempt(
    store,
    { item_id: item.id, attempt: 3 },
    { status: "out", reason: "it pushed no branch" },
  );
  const [pick] = queued();
  assert.equal(pick?.agent_type, "PICK");
  assert.equal(pick?.agent, PICK_AGENT);
  assert.deepEqual(store.pendingEvents(item.id), []);
  assert.equal(attemptsState(store.repos.attempts.of(item.id)), "open");
});

test("the only attempt with work is picked without a PICK run", (t) => {
  const { store, item, report, queued, followUps, status } = setup(t);
  report(2);
  for (const k of [1, 3])
    endAttempt(
      store,
      { item_id: item.id, attempt: k },
      { status: "out", reason: "failed" },
    );
  assert.deepEqual(queued(), []);
  assert.deepEqual(status(), ["out", "picked", "out"]);
  const [next] = followUps();
  assert.equal(next?.attempt, 2);
  assert.equal(next?.session_id, "s-2");
  assert.ok(next?.input.includes(`\`${workBranch(item, 2) ?? ""}\``));
  assert.match(
    store.messages(item.id).at(-1)?.body ?? "",
    /Nakara picked attempt 2 of 3/,
  );
});

test("no attempt with work tells the Foreman and pauses the item; implement may run again, once", (t) => {
  const { store, item } = setup(t);
  for (const k of [1, 2, 3])
    endAttempt(
      store,
      { item_id: item.id, attempt: k },
      { status: "out", reason: "failed" },
    );
  assert.deepEqual(
    store.pendingEvents(item.id).map((e) => e.kind),
    ["attempts_done"],
  );
  assert.equal(store.item(item.id)?.status, "paused");
  assert.equal(attemptsState(store.repos.attempts.of(item.id)), "done");
});

test("the PICK run's choice continues in that attempt's session; the latest implement session is the winner's", (t) => {
  const { store, item, report, followUps, status } = setup(t);
  for (const k of [1, 2, 3]) report(k);
  applyPick(store, item.id, { ok: true, report: "Pick: a3\nBest tests." });
  assert.deepEqual(status(), ["reported", "reported", "picked"]);
  assert.equal(
    store.repos.attempts.picked(item.id)?.reason,
    "The pick run: Best tests.",
  );
  assert.equal(followUps()[0]?.session_id, "s-3");
  assert.equal(store.latestAgentSession(item.id, "implement"), "s-3");
  assert.equal(attemptsState(store.repos.attempts.of(item.id)), "done");
  // A second pick result changes nothing.
  applyPick(store, item.id, { ok: true, report: "Pick: a1" });
  assert.equal(store.repos.attempts.picked(item.id)?.attempt, 3);
});

test("an attempt whose verify failed loses to one that passed, whatever the pick says; a failed pick takes the first eligible", (t) => {
  const a = setup(t);
  a.report(1, "failed");
  a.report(2);
  a.report(3);
  assert.deepEqual(
    eligible(a.store.repos.attempts.of(a.item.id)).map((x) => x.attempt),
    [2, 3],
  );
  applyPick(a.store, a.item.id, { ok: true, report: "Pick: a1" });
  assert.equal(a.store.repos.attempts.picked(a.item.id)?.attempt, 2);
  assert.match(
    a.store.repos.attempts.picked(a.item.id)?.reason ?? "",
    /named attempt 1, which cannot be picked/,
  );

  const b = setup(t);
  for (const k of [1, 2, 3]) b.report(k, "failed");
  applyPick(b.store, b.item.id, { ok: false, report: null, error: "boom" });
  assert.equal(b.store.repos.attempts.picked(b.item.id)?.attempt, 1);
  assert.match(
    b.store.repos.attempts.picked(b.item.id)?.reason ?? "",
    /pick run failed \(boom\)/,
  );
});

test("the Operator's pick replaces the last one until the picked agent continues, then it is final", (t) => {
  const { store, item, report, followUps, status } = setup(t);
  for (const k of [1, 2, 3]) report(k);
  assert.match(pickAttempt(store, item.id, 1, "operator", "x") ?? "", /^$/);
  applyPick(store, item.id, { ok: true, report: "Pick: a2" });
  // The pick run came too late: the Operator's pick stands.
  assert.deepEqual(status(), ["picked", "reported", "reported"]);
  assert.equal(
    pickAttempt(store, item.id, 3, "operator", "changed my mind"),
    null,
  );
  assert.deepEqual(status(), ["reported", "reported", "picked"]);
  const [first, second] = followUps();
  assert.equal(store.runById(first?.id ?? 0)?.status, "cancelled");
  assert.equal(second?.attempt, 3);
  store.markRunStarted(second?.id ?? 0, "/tmp/x.jsonl");
  assert.match(
    pickAttempt(store, item.id, 2, "operator", "again") ?? "",
    /the pick is final/,
  );
  assert.match(
    pickAttempt(store, item.id, 9, "operator", "x") ?? "",
    /does not exist/,
  );
});

test("an attempt still running, or one without work, cannot be picked", (t) => {
  const { store, item, report } = setup(t);
  report(1);
  assert.match(
    pickAttempt(store, item.id, 1, "operator", "x") ?? "",
    /still running/,
  );
  endAttempt(
    store,
    { item_id: item.id, attempt: 2 },
    { status: "out", reason: "no" },
  );
  report(3);
  assert.match(
    pickAttempt(store, item.id, 2, "operator", "x") ?? "",
    /no work to pick/,
  );
});
