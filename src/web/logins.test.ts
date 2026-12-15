import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { CliLogin } from "../harness/cli-login.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { createApi } from "./api.ts";
import { type InboxDto, inboxCount } from "./inbox.ts";
import { type HarnessLoginDto, markLoggedIn } from "./logins.ts";

function codexRun(store: Store, itemId: number, error: string | null) {
  const run = store.createRun({
    item_id: itemId,
    role: "agent",
    agent: "review",
    agent_type: "REVIEW",
    harness: "codex",
    model: null,
    session_id: null,
    input: "",
    status: "running",
  });
  store.finishRun(run.id, {
    status: error ? "failed" : "succeeded",
    result: null,
    error,
    cost_usd: 0,
    num_turns: null,
    duration_ms: 1,
    session_id: null,
    log_path: null,
  });
  return run;
}

test("a harness whose last run failed on its login shows in Settings and the Inbox until a login or a run that works", async (t) => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.db.close());
  const dir = mkdtempSync(join(tmpdir(), "nakara-login-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = new FactoryRegistry(store, loadConfig({}));
  const api = createApi(
    registry,
    loadConfig({}),
    undefined,
    undefined,
    undefined,
    undefined,
    null,
    new CliLogin({
      bin: "codex",
      home: join(dir, "codex"),
      onLoggedIn: () => {},
      spawn: () => {
        throw new Error("spawn codex ENOENT");
      },
    }),
  );
  const logins = async () =>
    (await (await api.request("/harness-logins")).json()) as HarnessLoginDto[];
  const inbox = async () =>
    (await (await api.request("/inbox")).json()) as InboxDto;
  const item = store.createItem({ title: "T", request: "R", source: "manual" });

  codexRun(store, item.id, null);
  assert.deepEqual(
    (await logins()).map((l) => [l.harness, l.failure]),
    [
      ["codex", null],
      ["claude", null],
      ["pi", null],
    ],
  );

  const failed = codexRun(
    store,
    item.id,
    "workspace routing discovery unauthorized (401)",
  );
  const [codex] = await logins();
  assert.equal(codex?.failure?.runId, failed.id);
  const { logins: cards, counts, entries } = await inbox();
  assert.deepEqual(
    cards.map((c) => [c.harness, c.runId, c.itemId]),
    [["codex", failed.id, item.id]],
  );
  // The item's failed run is its own entry; the login card counts besides it.
  assert.equal(counts.all, entries.length + 1);
  assert.equal(inboxCount(store), entries.length + 1);

  // A failure that is not the login does not count.
  codexRun(store, item.id, "exit code 1");
  assert.equal((await inbox()).logins.length, 0);

  // A login through Nakara clears an earlier failure.
  codexRun(store, item.id, "refresh token was already used");
  assert.equal((await inbox()).logins.length, 1);
  markLoggedIn(store, "codex");
  assert.equal((await inbox()).logins.length, 0);
  assert.ok((await logins())[0]?.loggedInAt);

  // Starting a login that cannot spawn fails with the reason.
  const started = (await (
    await api.request("/harness-logins/codex", { method: "POST" })
  ).json()) as HarnessLoginDto["login"];
  assert.deepEqual(
    [started?.status, started?.error],
    ["failed", "spawn codex ENOENT"],
  );
});
