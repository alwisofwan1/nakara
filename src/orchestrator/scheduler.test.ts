import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { CONCURRENCY_KEY } from "../db/instance-settings.ts";
import { quietTelemetry } from "../telemetry/metrics.ts";
import { RunControl } from "./run-support.ts";
import { Scheduler, type SchedulerHooks } from "./scheduler.ts";

/** A scheduler over an in-memory store; `hooks` start the work, `logged` collects what it logs. */
function fixture(
  t: TestContext,
  hooks: Partial<SchedulerHooks>,
  control = new RunControl(),
) {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const logged: [string, Record<string, unknown>][] = [];
  const log = quietTelemetry().log;
  t.mock.method(
    log,
    "error",
    (event: string, fields: Record<string, unknown> = {}) => {
      logged.push([event, fields]);
    },
  );
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  const scheduler = new Scheduler(
    store,
    loadConfig({ NAKARA_DATA_DIR: "/tmp/nakara-scheduler-test" }),
    control,
    {
      ready: () => true,
      pump: async () => {},
      foremanTurn: async () => {},
      agentRun: async () => {},
      ...hooks,
    },
    log,
  );
  const item = (title: string) => {
    const created = store.createItem({
      title,
      request: title,
      source: "manual",
    });
    store.addEvent(created.id, "human_message", { message: title });
    return created;
  };
  // Lets rejections that nobody handles surface before the test asserts.
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  };
  return { store, scheduler, item, logged, unhandled, settle };
}

test("a foreman turn that throws synchronously ends nothing: the item pauses and the other items still start", async (t) => {
  const started: number[] = [];
  let bad = 0;
  const { store, scheduler, item, logged, unhandled, settle } = fixture(t, {
    foremanTurn: (itemId) => {
      if (itemId === bad) throw new Error("Work item has no factory.");
      started.push(itemId);
      return Promise.resolve();
    },
  });
  bad = item("broken").id;
  const good = item("fine").id;
  await scheduler.pump();
  await settle();
  assert.deepEqual(started, [good]);
  assert.equal(unhandled.length, 0);
  assert.equal(store.item(bad)?.status, "paused");
  // Its events are handled, so the next pump does not retry the turn in a loop.
  assert.ok(!store.itemsWithPendingEvents().includes(bad));
  const [event, fields] =
    logged.find(([e]) => e === "scheduler.track_failed") ?? [];
  assert.equal(event, "scheduler.track_failed");
  assert.equal(fields?.item_id, bad);
});

test("an agent run whose promise rejects is failed, frees its slot and is not an unhandled rejection", async (t) => {
  const { store, scheduler, item, logged, unhandled, settle } = fixture(t, {
    agentRun: () => Promise.reject(new Error("failCrashed threw")),
  });
  const created = item("agent");
  const queued = store.createRun({
    item_id: created.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "Build it",
    session_id: null,
    status: "queued",
  });
  await scheduler.pump();
  await settle();
  assert.equal(unhandled.length, 0);
  assert.equal(store.runById(queued.id)?.status, "failed");
  assert.deepEqual(store.queuedRuns(), []);
  assert.deepEqual(store.runningRuns(), []);
  // The foreman hears about the failed run, as it does when the factory fails one.
  assert.ok(
    store
      .pendingEvents(created.id)
      .some((e) => e.kind === "agent_report" && e.payload.includes("failed")),
  );
  const [, fields] = logged.find(([e]) => e === "scheduler.track_failed") ?? [];
  assert.equal(fields?.item_id, created.id);
  assert.equal(fields?.run_id, queued.id);
});

test("when recording the failure throws too, nothing is unhandled and the scheduler keeps going", async (t) => {
  const started: number[] = [];
  const { store, scheduler, item, logged, unhandled, settle } = fixture(t, {
    foremanTurn: (itemId) => {
      if (itemId === first) throw new Error("boom");
      started.push(itemId);
      return Promise.resolve();
    },
  });
  const first = item("first").id;
  const second = item("second").id;
  // SQLite busy: the error path cannot write.
  store.markEventsProcessed = () => {
    throw new Error("database is locked");
  };
  await scheduler.pump();
  await settle();
  assert.equal(unhandled.length, 0);
  assert.deepEqual(started, [second]);
  assert.ok(logged.some(([e]) => e === "scheduler.recover_failed"));
  // No immediate re-pump: the item's events are still pending, and the interval retries.
  assert.equal(store.itemsWithPendingEvents().includes(first), true);
});

test("a crashed foreman turn keeps the events that arrived while it ran, and fails its foreman run", async (t) => {
  let id = 0;
  const { store, scheduler, item, settle } = fixture(t, {
    foremanTurn: () => {
      // A message arrives mid-turn, then the hook throws.
      store.addEvent(id, "human_message", { message: "while you ran" });
      throw new Error("boom");
    },
  });
  id = item("busy").id;
  const run = store.createRun({
    item_id: id,
    role: "foreman",
    agent: "foreman",
    agent_type: "FOREMAN",
    harness: "claude",
    model: null,
    input: "",
    session_id: null,
    status: "running",
  });
  await scheduler.pump();
  await settle();
  assert.equal(store.runById(run.id)?.status, "failed");
  assert.equal(store.pendingEvents(id).length, 1);
});

test("when failing the run throws, nothing is unhandled and the run is left for the interval", async (t) => {
  const { store, scheduler, item, logged, unhandled, settle } = fixture(t, {
    agentRun: () => Promise.reject(new Error("boom")),
  });
  const created = item("agent");
  store.createRun({
    item_id: created.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "Build it",
    session_id: null,
    status: "queued",
  });
  store.finishRun = () => {
    throw new Error("database is locked");
  };
  await scheduler.pump();
  await settle();
  assert.equal(unhandled.length, 0);
  assert.ok(logged.some(([e]) => e === "scheduler.recover_failed"));
});

/** A Conversation in the default factory with `n` queued turns, each its own Conversation unless `same`. */
function turns(
  store: Store,
  n: number,
  same = false,
): ReturnType<Store["repos"]["runs"]["createConversationTurn"]>[] {
  const factoryId = store.repos.factories.defaultFactory().id;
  const shared = store.repos.conversations.start(factoryId, "Hi").conversation;
  return Array.from({ length: n }, () =>
    store.repos.runs.createConversationTurn({
      conversation_id: same
        ? shared.id
        : store.repos.conversations.start(factoryId, "Hi").conversation.id,
      factory_id: factoryId,
      agent: "foreman",
      harness: "claude",
      model: null,
      input: "",
      session_id: null,
    }),
  );
}

test("Conversation Turns start first, take no agent slot and have no cap; one per Conversation and factory", async (t) => {
  const started: string[] = [];
  const release: (() => void)[] = [];
  const { store, scheduler, settle } = fixture(t, {
    agentRun: async (run) => {
      started.push(`run ${run.id}`);
    },
    conversations: {
      ready: () => true,
      // As the runner does: running until released, then ended.
      turn: (turn) => {
        started.push(`turn ${turn.id}`);
        store.markRunStarted(turn.id, "/tmp/log");
        return new Promise<void>((r) =>
          release.push(() => {
            store.repos.runs.finishRun(turn.id, {
              status: "succeeded",
              result: "ok",
              error: null,
              cost_usd: 0,
              num_turns: 1,
              duration_ms: 1,
              session_id: null,
              log_path: null,
            });
            r();
          }),
        );
      },
    },
  });
  // One agent slot: the turns must not take it.
  store.setKv(CONCURRENCY_KEY, "1");
  const work = store.createItem({ title: "W", request: "W", source: "manual" });
  const agentRun = store.createRun({
    item_id: work.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "go",
    session_id: null,
    status: "queued",
  });
  const separate = turns(store, 3);
  const [first, second] = turns(store, 2, true);
  await scheduler.pump();
  await settle();
  assert.deepEqual(started, [
    ...[...separate, first].map((r) => `turn ${r?.id}`),
    `run ${agentRun.id}`,
  ]);
  // The second turn of the same Conversation waits for the first to end.
  await scheduler.pump();
  await settle();
  assert.ok(!started.includes(`turn ${second?.id}`));
  for (const r of release.splice(0)) r();
  await settle();
  await scheduler.pump();
  await settle();
  assert.ok(started.includes(`turn ${second?.id}`));
});

test("a Conversation is held from a turn's launch until it settles, though its run ended before; a delete waits (#237, V12)", async (t) => {
  const steps: (() => void)[] = [];
  const step = () => new Promise<void>((r) => steps.push(r));
  const control = new RunControl();
  const { store, scheduler, settle } = fixture(
    t,
    {
      conversations: {
        ready: () => true,
        turn: async (turn) => {
          await step(); // its setup: the run is still queued
          store.markRunStarted(turn.id, "/tmp/log");
          store.repos.runs.finishRun(turn.id, {
            status: "succeeded",
            result: "ok",
            error: null,
            cost_usd: 0,
            num_turns: 1,
            duration_ms: 1,
            session_id: null,
            log_path: null,
          });
          await step(); // its run has ended, its work has not
        },
      },
    },
    control,
  );
  const [turn] = turns(store, 1);
  assert.ok(turn);
  const id = turn.conversation_id;
  store.repos.conversations.archive(id);
  const now = store.repos.conversations.conversation(id);
  const seen = {
    lastMessageId: now?.last_message_id ?? 0,
    archivedAt: now?.archived_at ?? "",
  };
  const remove = () =>
    store.repos.conversations.deleteArchived(id, seen, {
      held: () => control.conversationHolds.held(id),
      before: () => {},
    });
  await scheduler.pump();
  assert.deepEqual(remove(), { reason: "busy", working: true });
  steps.shift()?.();
  await settle();
  assert.deepEqual(remove(), { reason: "busy", working: false });
  steps.shift()?.();
  await settle();
  assert.equal(remove(), undefined);
  assert.equal(store.repos.conversations.conversation(id), undefined);
  // Nothing of it starts again.
  await scheduler.pump();
  await settle();
  assert.equal(steps.length, 0);
});

test("a factory that cannot start work holds its turns queued", async (t) => {
  const started: number[] = [];
  const { store, scheduler, settle } = fixture(t, {
    conversations: {
      ready: () => false,
      turn: async (turn) => {
        started.push(turn.id);
      },
    },
  });
  const [held] = turns(store, 1);
  await scheduler.pump();
  await settle();
  assert.deepEqual(started, []);
  assert.equal(
    store.repos.runs.conversationTurn(held?.id ?? 0)?.status,
    "queued",
  );
});

test("a turn that throws fails with a word in its Conversation and ends nothing else", async (t) => {
  const { store, scheduler, logged, unhandled, settle } = fixture(t, {
    conversations: {
      ready: () => true,
      turn: () => {
        throw new Error("no orchestrator");
      },
    },
  });
  const [turn] = turns(store, 1);
  await scheduler.pump();
  await settle();
  assert.equal(unhandled.length, 0);
  const ended = store.repos.runs.conversationTurn(turn?.id ?? 0);
  assert.equal(ended?.status, "failed");
  assert.match(ended?.error ?? "", /no orchestrator/);
  assert.match(
    store.repos.conversations.messages(turn?.conversation_id ?? 0).at(-1)
      ?.body ?? "",
    /^The Foreman could not answer: Nakara error/,
  );
  assert.ok(logged.some(([e]) => e === "scheduler.turn_failed"));
});

test("a Linked Work Item starts nothing until the other's PR merges; then dependency_merged wakes its Foreman (#148)", async (t) => {
  const started: number[] = [];
  const ran: number[] = [];
  const { store, scheduler, settle } = fixture(t, {
    foremanTurn: async (itemId) => {
      started.push(itemId);
      store.markEventsProcessed(store.pendingEvents(itemId).map((e) => e.id));
    },
    agentRun: async (run) => {
      ran.push(run.id);
      store.finishRun(run.id, {
        status: "succeeded",
        result: "ok",
        error: null,
        cost_usd: 0,
        num_turns: 1,
        duration_ms: 1,
        session_id: null,
        log_path: null,
      });
    },
  });
  const api = store.createItem({
    title: "API",
    request: "r",
    source: "manual",
  });
  const ui = store.createItem({
    title: "UI",
    request: "r",
    source: "manual",
    waitsFor: [api.id],
  });
  store.addEvent(ui.id, "work_received", {});
  const queued = store.createRun({
    item_id: ui.id,
    role: "agent",
    agent: "implement",
    agent_type: "IMPLEMENT",
    harness: "claude",
    model: null,
    input: "build",
    session_id: null,
    status: "queued",
  });
  await scheduler.pump();
  await settle();
  assert.deepEqual(started, []);
  assert.deepEqual(ran, []);

  store.updateItem(api.id, {
    pr_url: "https://github.com/o/r/pull/1",
    pr_merged: 1,
  });
  await scheduler.pump();
  await settle();
  assert.deepEqual(started, [ui.id]);
  assert.deepEqual(ran, [queued.id]);
  const event = store.events(ui.id).find((e) => e.kind === "dependency_merged");
  assert.deepEqual(JSON.parse(event?.payload ?? "{}"), {
    waitsFor: api.id,
    label: "default #1",
    merged: [
      {
        id: api.id,
        label: "default #1",
        prUrl: "https://github.com/o/r/pull/1",
      },
    ],
  });
  assert.equal(store.item(ui.id)?.status, "active");
  // Told once.
  await scheduler.pump();
  await settle();
  assert.equal(
    store.events(ui.id).filter((e) => e.kind === "dependency_merged").length,
    1,
  );
});

test("when the Work Item it waits for closes without merging, dependency_closed wakes its Foreman to ask the Operator (#148)", async (t) => {
  const started: number[] = [];
  const { store, scheduler, settle } = fixture(t, {
    foremanTurn: async (itemId) => {
      started.push(itemId);
      store.markEventsProcessed(store.pendingEvents(itemId).map((e) => e.id));
    },
  });
  const api = store.createItem({
    title: "API",
    request: "r",
    source: "manual",
  });
  const ui = store.createItem({
    title: "UI",
    request: "r",
    source: "manual",
    waitsFor: [api.id],
  });
  store.addEvent(ui.id, "work_received", {});
  store.updateItem(api.id, { stage: "cancelled", status: "done" });
  await scheduler.pump();
  await settle();
  assert.deepEqual(started, [ui.id]);
  assert.deepEqual(
    store.events(ui.id).map((e) => e.kind),
    ["work_received", "dependency_closed"],
  );
});

/** Work Items in a graph (#46): each foreman turn and agent run started, in order; runs stay running until ended. */
function graph(t: TestContext, control?: RunControl) {
  const turns: number[] = [];
  const runs: number[] = [];
  const hooks: Partial<SchedulerHooks> = {
    foremanTurn: async (itemId) => {
      turns.push(itemId);
      f.store.markEventsProcessed(
        f.store.pendingEvents(itemId).map((e) => e.id),
      );
    },
    agentRun: async (run) => {
      runs.push(run.id);
      f.store.markRunStarted(run.id, "");
    },
  };
  const f = fixture(t, hooks, control);
  const make = (title: string, waitsFor: number[] = []) =>
    f.store.createItem({ title, request: "r", source: "manual", waitsFor }).id;
  const queue = (itemId: number) =>
    f.store.createRun({
      item_id: itemId,
      role: "agent",
      agent: "implement",
      agent_type: "IMPLEMENT",
      harness: "claude",
      model: null,
      input: "build",
      session_id: null,
      status: "queued",
    }).id;
  const end = (runId: number) =>
    f.store.finishRun(runId, {
      status: "succeeded",
      result: "ok",
      error: null,
      cost_usd: 0,
      num_turns: 1,
      duration_ms: 1,
      session_id: null,
      log_path: null,
    });
  const merge = (id: number) =>
    f.store.updateItem(id, {
      pr_url: `https://github.com/o/r/pull/${id}`,
      pr_merged: 1,
    });
  const cancel = (id: number) => {
    f.store.cancelQueuedRuns(id);
    f.store.updateItem(id, { stage: "cancelled", status: "done" });
  };
  const kinds = (id: number) => f.store.events(id).map((e) => e.kind);
  const pump = async (scheduler = f.scheduler) => {
    await scheduler.pump();
    await f.settle();
  };
  /** Another Scheduler on the same database, as after a restart. */
  const restarted = () =>
    new Scheduler(
      f.store,
      loadConfig({ NAKARA_DATA_DIR: "/tmp/nakara-scheduler-test" }),
      new RunControl(),
      {
        ready: () => true,
        pump: async () => {},
        foremanTurn: async () => {},
        agentRun: async () => {},
        ...hooks,
      },
      quietTelemetry().log,
    );
  return {
    ...f,
    turns,
    runs,
    make,
    queue,
    end,
    merge,
    cancel,
    kinds,
    pump,
    restarted,
  };
}

test("in a diamond both middle parts start in one pump, and the last starts once, after both merged, restarts included (#46)", async (t) => {
  const g = graph(t);
  const a = g.make("A");
  const b = g.make("B", [a]);
  const c = g.make("C", [a]);
  const d = g.make("D", [b, c]);
  for (const id of [b, c, d]) g.store.addEvent(id, "work_received", {});
  const [runB, runC, runD] = [g.queue(b), g.queue(c), g.queue(d)];
  await g.pump();
  assert.deepEqual([g.turns, g.runs], [[], []]);

  g.merge(a);
  await g.pump();
  assert.deepEqual(g.turns, [b, c]);
  assert.deepEqual(g.runs, [runB, runC]);
  for (const run of [runB, runC]) g.end(run);

  // A partial merge starts nothing, and tells nobody.
  g.merge(b);
  await g.pump();
  await g.pump(g.restarted());
  assert.deepEqual(g.turns, [b, c]);
  assert.deepEqual(g.runs, [runB, runC]);
  assert.deepEqual(g.kinds(d), ["work_received"]);
  assert.equal(g.store.item(d)?.status, "waiting_human");

  g.merge(c);
  await g.pump();
  assert.deepEqual(g.turns, [b, c, d]);
  assert.deepEqual(g.runs, [runB, runC, runD]);
  assert.equal(g.store.item(d)?.status, "active");
  await g.pump();
  // The merges reported again, and a restart.
  g.merge(b);
  g.merge(c);
  await g.pump(g.restarted());
  assert.deepEqual(g.turns, [b, c, d]);
  assert.deepEqual(g.runs, [runB, runC, runD]);
  assert.deepEqual(g.kinds(d), ["work_received", "dependency_merged"]);
  const payload = JSON.parse(g.store.events(d).at(-1)?.payload ?? "{}");
  assert.equal(payload.waitsFor, c);
  assert.equal(payload.label, `default #${b}, default #${c}`);
  assert.deepEqual(
    payload.merged.map((m: { id: number }) => m.id),
    [b, c],
  );
});

test("one merged and one cancelled dependency start no agent run, a queued one neither, and ask once over pumps and a restart (#46)", async (t) => {
  const g = graph(t);
  const [a, b] = [g.make("A"), g.make("B")];
  const c = g.make("C", [a, b]);
  // Waits for the one that merges only: a sibling the failure does not touch.
  const sibling = g.make("Sibling", [a]);
  const indirect = g.make("Indirect", [c]);
  g.queue(c);
  g.queue(indirect);
  const siblingRun = g.queue(sibling);
  g.merge(a);
  g.cancel(b);
  await g.pump();
  await g.pump();
  await g.pump(g.restarted());
  assert.deepEqual(g.runs, [siblingRun]);
  assert.deepEqual(g.kinds(c), ["dependency_closed"]);
  assert.deepEqual(g.turns, [c, sibling]);
  assert.deepEqual(g.kinds(indirect), []);
  assert.equal(g.store.item(c)?.status, "waiting_human");

  // A message may wake its Foreman, but no agent run starts.
  g.store.addEvent(c, "human_message", { message: "And now?" });
  await g.pump();
  assert.deepEqual(g.turns, [c, sibling, c]);
  assert.deepEqual(g.runs, [siblingRun]);

  // The Operator cancels it: the rule now applies to the one behind it.
  g.cancel(c);
  await g.pump();
  await g.pump();
  assert.deepEqual(g.kinds(indirect), ["dependency_closed"]);
  assert.deepEqual(g.runs, [siblingRun]);
});

test("one cancelled dependency wakes the Foreman at once while another is still open, and each closed one is told once (#46)", async (t) => {
  const g = graph(t);
  const [a, b] = [g.make("A"), g.make("B")];
  const c = g.make("C", [a, b]);
  g.queue(c);
  g.cancel(a);
  await g.pump();
  assert.deepEqual(g.turns, [c]);
  g.cancel(b);
  await g.pump();
  await g.pump();
  assert.deepEqual(g.turns, [c, c]);
  assert.deepEqual(
    g.store.events(c).map((e) => JSON.parse(e.payload)),
    [
      { waitsFor: a, label: `default #${a}` },
      { waitsFor: b, label: `default #${b}` },
    ],
  );
  assert.deepEqual(g.runs, []);
});

test("a dependency that is paused, over its Budget, or has its PR closed while open keeps its dependents waiting (#46)", async (t) => {
  const g = graph(t);
  const paused = g.make("Paused");
  const spent = g.make("Over its Budget");
  const closedPr = g.make("PR closed");
  g.store.updateItem(paused, { status: "paused" });
  g.store.updateItem(spent, { cost_usd: 99, budget_usd: 5 });
  g.store.updateItem(closedPr, { pr_url: "https://github.com/o/r/pull/9" });
  g.store.addEvent(closedPr, "pr_closed", {
    prUrl: "https://github.com/o/r/pull/9",
  });
  const held = [paused, spent, closedPr].map((id) => g.make("Held", [id]));
  for (const id of held) {
    g.queue(id);
    g.store.addEvent(id, "human_message", { message: "Start?" });
  }
  await g.pump();
  await g.pump();
  assert.deepEqual(g.runs, []);
  assert.deepEqual(g.turns, [closedPr]);
  for (const id of held) assert.deepEqual(g.kinds(id), ["human_message"]);
});

test("with 2 slots and 5 ready parts, at most 2 agent runs are active, and they start in run-id order (#46)", async (t) => {
  const g = graph(t);
  g.store.setKv(CONCURRENCY_KEY, "2");
  const a = g.make("A");
  // Queued against the order the items were made in: the run's id decides.
  const parts = [1, 2, 3, 4, 5].map((n) => g.make(`Part ${n}`, [a])).reverse();
  const queued = parts.map(g.queue);
  g.merge(a);
  for (let ended = 0; ended < queued.length; ended++) {
    await g.pump();
    await g.pump();
    const active = g.store.runningRuns().map((r) => r.id);
    assert.deepEqual(active, queued.slice(ended, ended + 2));
    assert.deepEqual(g.runs, queued.slice(0, ended + 2));
    g.end(queued[ended] as number);
  }
  assert.deepEqual(g.runs, queued);
});
