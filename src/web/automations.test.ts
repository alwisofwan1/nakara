import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store, stubFactorySeed } from "../db.ts";
import {
  type AutomationDef,
  type Definition,
  fileRevision,
} from "../definition/load.ts";
import { loadConfig } from "../config.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { createApi } from "./api.ts";
import { readReport } from "./report.ts";
import { cronMatches, parseCron, Scheduler } from "../intake/schedule.ts";
import {
  type AutomationDto,
  nextFire,
  readAutomations,
} from "./automations.ts";

const now = new Date("2026-10-22T12:34:30Z");
const definitions: AutomationDef[] = [
  {
    name: "weekly",
    agent: "foreman",
    instructions: "Check tests.\n\nReport results.",
    frontmatter: {
      enabled: false,
      displayName: "Weekly check",
      triggers: [
        {
          provider: "schedule",
          event: "cron_fired",
          schedule: { cron: "0 2 * * 1" },
        },
        { provider: "nakara", event: "manual" },
      ],
    },
  },
];

test("next fire scans strictly future UTC minutes with parser semantics and a bound", () => {
  assert.equal(nextFire("* * * * *", now), "2026-10-22T12:35:00.000Z");
  assert.equal(
    nextFire("@daily", new Date("2026-12-31T23:59:00Z")),
    "2027-01-01T00:00:00.000Z",
  );
  assert.equal(nextFire("0 2 * * 1", now), "2026-10-26T02:00:00.000Z");
  assert.equal(nextFire("0 0 29 2 *", now), "2028-02-29T00:00:00.000Z");
  assert.equal(nextFire("0 0 31 2 *", now), null);
  assert.equal(nextFire("0 0 1 * 0", now), "2026-10-25T00:00:00.000Z");
  assert.equal(nextFire("*/5 * * * *", now, 1), "2026-10-22T12:35:00.000Z");
  assert.equal(nextFire("@daily", now, 1), null);
  assert.throws(() => nextFire("invalid", now));
});

test("next fire skips non-matching days and agrees with a minute-by-minute scan", () => {
  const started = performance.now();
  assert.equal(nextFire("0 0 31 2 *", now), null);
  assert.ok(performance.now() - started < 100);
  const brute = (cron: string, bound: number) => {
    const parsed = parseCron(cron);
    const date = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
    for (let minute = 0; minute < bound; minute++) {
      date.setTime(date.getTime() + 60_000);
      if (cronMatches(parsed, date)) return date.toISOString();
    }
    return null;
  };
  for (const cron of ["30 12 * * *", "15,45 */6 1,15 * 5", "0 9-17 * 11 1-5"])
    for (const bound of [1, 60, 24 * 60, 60 * 24 * 60])
      assert.equal(
        nextFire(cron, now, bound),
        brute(cron, bound),
        `${cron} within ${bound}`,
      );
});

test("automation projection includes disabled definitions, triggers and bounded item history without writes", () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  try {
    assert.deepEqual(readAutomations(store, [], now), []);
    const empty = readAutomations(store, definitions, now)[0];
    assert.ok(empty);
    assert.equal(empty.description, "Check tests.");
    assert.equal(empty.itemCount, 0);
    assert.equal(empty.enabled, false);
    assert.equal(empty.triggers[0]?.nextFire, "2026-10-26T02:00:00.000Z");
    assert.equal(empty.triggers[1]?.nextFire, null);
    for (let i = 0; i < 207; i++)
      store.createItem({
        title: `Item ${i}`,
        request: "private request",
        source: "manual",
        automation: "weekly",
      });
    store.createItem({
      title: "Other",
      request: "",
      source: "manual",
      automation: "other",
    });
    const dto = readAutomations(store, definitions, now)[0];
    assert.ok(dto);
    assert.equal(dto.itemCount, 207);
    assert.deepEqual(
      dto.recentItems.map((item) => item.id),
      [207, 206, 205, 204, 203],
    );
    assert.ok(!JSON.stringify(dto).includes("private request"));
    assert.deepEqual(readAutomations(store, definitions, now)[0], dto);
    // Only schedule/cron_fired has a validated, firing cron.
    const [webhook] = readAutomations(
      store,
      [
        {
          name: "webhook",
          agent: "foreman",
          instructions: "",
          frontmatter: {
            enabled: true,
            triggers: [
              {
                provider: "github",
                event: "issue_labeled",
                schedule: { cron: "not a cron" },
              },
            ],
          },
        },
      ],
      now,
    );
    assert.equal(webhook?.triggers[0]?.cron, null);
    assert.equal(webhook?.triggers[0]?.nextFire, null);
    assert.deepEqual(webhook?.triggers[0]?.filter, {});
    // Without a labels filter, a labeled trigger shows the factory's label it polls.
    const labeled = (
      filter: Record<string, unknown> | undefined,
    ): AutomationDef => ({
      name: "labeled",
      agent: "foreman",
      instructions: "",
      frontmatter: {
        enabled: true,
        triggers: [{ provider: "github", event: "issue_labeled", filter }],
      },
    });
    const filterOf = (automation: AutomationDef) =>
      readAutomations(store, [automation], now, "factory:Harbor")[0]
        ?.triggers[0]?.filter;
    assert.deepEqual(filterOf(labeled(undefined)), {
      labels: ["factory:Harbor"],
    });
    assert.deepEqual(filterOf(labeled({ repos: [] })), {
      labels: ["factory:Harbor"],
      repos: [],
    });
    assert.deepEqual(filterOf(labeled({ labels: ["bug"] })), {
      labels: ["bug"],
    });
  } finally {
    store.db.close();
  }
});

test("automations API validates inputs and reads the latest definition", async () => {
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  try {
    const registry = new FactoryRegistry(store, loadConfig({}));
    const activate = (automations: AutomationDef[]) => {
      registry.default.definition = { automations } as unknown as Definition;
    };
    activate([]);
    const api = createApi(registry, loadConfig({}));
    assert.deepEqual(
      await (await api.request("/f/default/automations")).json(),
      [],
    );
    activate(definitions);
    const response = await api.request("/f/default/automations");
    assert.equal(response.status, 200);
    assert.equal(
      ((await response.json()) as { name: string }[])[0]?.name,
      "weekly",
    );
    const invalid = await api.request("/f/default/automations?unexpected=1");
    assert.equal(invalid.status, 400);
    assert.equal(
      ((await invalid.json()) as { error: { code: string } }).error.code,
      "invalid_input",
    );
  } finally {
    store.db.close();
  }
});

test("the enabled switch and instructions save to automation.md, reload, and Run now creates a manual item", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-automations-"));
  const root = join(dir, "factory");
  await cp("factory", root, { recursive: true });
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: () => ({ ...stubFactorySeed(), definition_dir: root }),
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_DATA_DIR: dir }),
  );
  const factory = registry.default;
  // Items are created, but no foreman turn starts.
  factory.pump = async () => {};
  try {
    await factory.reloadDefinition();
    const api = createApi(registry, factory.config);
    const scheduler = new Scheduler(factory);
    const send = (method: string, path: string, body?: unknown) =>
      api.request(`/f/default${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const read = async () =>
      (
        (await (
          await api.request("/f/default/automations")
        ).json()) as AutomationDto[]
      ).find((a) => a.name === "weekly-health-check");
    const path = join(root, "automations/weekly-health-check/automation.md");
    const weekly = await read();
    assert.equal(weekly?.enabled, false);
    assert.equal(weekly?.revision, fileRevision(await readFile(path)));
    const revision = weekly?.revision ?? "";

    assert.equal(
      (await send("PUT", "/automations/weekly-health-check", { enabled: true }))
        .status,
      400,
    );
    assert.equal(
      (await send("PUT", "/automations/missing", { enabled: true, revision }))
        .status,
      404,
    );
    const enabled = await send("PUT", "/automations/weekly-health-check", {
      enabled: true,
      revision,
    });
    assert.equal(enabled.status, 200);
    const saved = (await enabled.json()) as { ok: boolean; revision: string };
    assert.equal(saved.ok, true);
    assert.equal(saved.revision, fileRevision(await readFile(path)));
    assert.match(await readFile(path, "utf8"), /^enabled: true$/m);
    assert.equal((await read())?.enabled, true);
    // Mondays 02:00 UTC: the enabled schedule fires once.
    scheduler.tick(new Date("2026-10-26T02:00:10Z"));
    assert.equal(store.automationHistory("weekly-health-check").count, 1);
    // Scheduled work has no Requester.
    assert.equal(
      store.items().find((i) => i.source === "schedule")?.requester,
      null,
    );

    // The form from before the save is stale.
    const stale = await send("PUT", "/automations/weekly-health-check", {
      enabled: false,
      revision,
    });
    assert.equal(stale.status, 409);
    assert.equal(
      ((await stale.json()) as { error: { code: string } }).error.code,
      "conflict",
    );
    const disabled = await send("PUT", "/automations/weekly-health-check", {
      enabled: false,
      revision: saved.revision,
    });
    assert.equal(disabled.status, 200);
    assert.equal((await read())?.enabled, false);
    // A disabled schedule no longer fires.
    scheduler.tick(new Date("2026-11-02T02:00:10Z"));
    assert.equal(store.automationHistory("weekly-health-check").count, 1);

    // Instructions round-trip; the switch keeps its value.
    const current = (await read())?.revision ?? "";
    const edited = await send("PUT", "/automations/weekly-health-check", {
      instructions: "Run the tests.\n\nReport failures as issues.",
      revision: current,
    });
    assert.equal(edited.status, 200);
    const after = await read();
    assert.equal(
      after?.instructions,
      "Run the tests.\n\nReport failures as issues.",
    );
    assert.equal(after?.enabled, false);
    assert.equal(
      factory.definition?.automations.find(
        (a) => a.name === "weekly-health-check",
      )?.instructions,
      "Run the tests.\n\nReport failures as issues.",
    );

    const policy = async (response: Response) => {
      assert.equal(response.status, 409);
      return (
        (await response.json()) as { error: { code: string; message: string } }
      ).error;
    };
    // A disabled automation does not run, as New work refuses it.
    assert.deepEqual(
      await policy(await send("POST", "/automations/weekly-health-check/run")),
      {
        code: "policy",
        message: "weekly-health-check is not an enabled automation.",
      },
    );
    assert.equal(store.automationHistory("weekly-health-check").count, 1);

    // Run now: the schedule's item, with source manual and the automation.
    await send("PUT", "/automations/weekly-health-check", {
      enabled: true,
      revision: (await read())?.revision,
    });
    const run = await send("POST", "/automations/weekly-health-check/run");
    assert.equal(run.status, 201);
    const { id, title } = (await run.json()) as { id: number; title: string };
    const item = store.item(id);
    assert.equal(item?.source, "manual");
    assert.equal(item?.automation, "weekly-health-check");
    assert.equal(item?.requester, "operator");
    assert.match(
      title,
      /^Weekly health check \(\d{4}-\d\d-\d\d \d\d:\d\d UTC\)$/,
    );
    assert.match(
      item?.request ?? "",
      /^Scheduled run of Weekly health check \(cron `0 2 \* \* 1`, UTC\)/,
    );
    assert.equal(store.automationHistory("weekly-health-check").count, 2);
    // An event-triggered automation needs its event's request: New work, not Run now.
    const labeled = await policy(
      await send("POST", "/automations/issue-labeled/run"),
    );
    assert.equal(labeled.code, "policy");
    assert.match(labeled.message, /no schedule/);
    assert.equal(store.automationHistory("issue-labeled").count, 0);
    assert.equal((await send("POST", "/automations/missing/run")).status, 404);
    // Without a loaded definition, both writes and runs are policy refusals.
    factory.definition = undefined;
    assert.equal(
      (await policy(await send("POST", "/automations/weekly-health-check/run")))
        .code,
      "policy",
    );
    assert.equal(
      (
        await policy(
          await send("PUT", "/automations/weekly-health-check", {
            enabled: false,
            revision: (await read())?.revision ?? "0".repeat(64),
          }),
        )
      ).code,
      "policy",
    );
    assert.equal(store.automationHistory("weekly-health-check").count, 2);
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the name, trigger and starting agent save through the API; refused edits return 422 and write nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-automations-"));
  const root = join(dir, "factory");
  await cp("factory", root, { recursive: true });
  const path = join(root, "automations/telegram-request/automation.md");
  // Two triggers: the drawer shows them read-only.
  await mkdir(join(root, "automations/chat"));
  await writeFile(
    join(root, "automations/chat/automation.md"),
    "---\ntriggers:\n  - provider: telegram\n    event: message\n  - provider: slack\n    event: message\n    filter: { members: [U0123ABC] }\n---\nChat.\n",
  );
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: () => ({ ...stubFactorySeed(), definition_dir: root }),
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_DATA_DIR: dir }),
  );
  const factory = registry.default;
  try {
    assert.ok((await factory.reloadDefinition())?.ok);
    const api = createApi(registry, factory.config);
    const put = (name: string, body: unknown) =>
      api.request(`/f/default/automations/${name}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const read = async (name: string) =>
      (
        (await (
          await api.request("/f/default/automations")
        ).json()) as AutomationDto[]
      ).find((a) => a.name === name);
    const refused = async (name: string, file: string, body: object) => {
      const before = await readFile(file, "utf8");
      const response = await put(name, {
        revision: fileRevision(Buffer.from(before)),
        ...body,
      });
      assert.equal(response.status, 422);
      const { error } = (await response.json()) as {
        error: { code: string; problems: { message: string }[] };
      };
      assert.equal(error.code, "invalid_definition");
      assert.equal(await readFile(file, "utf8"), before);
      return error.problems.map((p) => p.message).join("\n");
    };

    assert.match(
      await refused("telegram-request", path, {
        trigger: { kind: "schedule", cron: "every day" },
      }),
      /must have 5 fields/,
    );
    assert.match(
      await refused("telegram-request", path, { agent: "ghost" }),
      /agent "ghost" is not defined/,
    );
    const chat = join(root, "automations/chat/automation.md");
    assert.match(
      await refused("chat", chat, {
        displayName: "Chat",
        trigger: { kind: "telegram" },
      }),
      /several triggers/,
    );
    // An unknown trigger kind is a bad request.
    assert.equal(
      (
        await put("telegram-request", {
          revision: (await read("telegram-request"))?.revision,
          trigger: { kind: "comment", prefix: "/nakara" },
        })
      ).status,
      400,
    );

    const saved = await put("telegram-request", {
      revision: (await read("telegram-request"))?.revision,
      displayName: "Nightly report",
      agent: "triage",
      trigger: { kind: "schedule", cron: "0 3 * * *" },
    });
    assert.equal(saved.status, 200);
    const after = await read("telegram-request");
    assert.equal(after?.displayName, "Nightly report");
    assert.equal(after?.agent, "triage");
    assert.deepEqual(
      after?.triggers.map((t) => [t.provider, t.event, t.cron]),
      [["schedule", "cron_fired", "0 3 * * *"]],
    );
    assert.ok(after?.triggers[0]?.nextFire);

    const preview = async (cron: string) =>
      (
        await api.request(
          `/f/default/automations/cron-preview?cron=${encodeURIComponent(cron)}`,
        )
      ).json();
    assert.deepEqual(await preview("* * 31 2 *"), {
      valid: true,
      nextFire: null,
    });
    assert.equal(
      ((await preview("@daily")) as { nextFire: string }).nextFire.slice(11),
      "00:00:00.000Z",
    );
    assert.equal(((await preview("nope")) as { valid: boolean }).valid, false);
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an automation created through the API is listed and fires; deleting it stops it and keeps its work items", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-automations-"));
  const root = join(dir, "factory");
  await cp("factory", root, { recursive: true });
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: () => ({ ...stubFactorySeed(), definition_dir: root }),
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_DATA_DIR: dir }),
  );
  const factory = registry.default;
  // Items are created, but no foreman turn starts.
  factory.pump = async () => {};
  try {
    assert.ok((await factory.reloadDefinition())?.ok);
    const api = createApi(registry, factory.config);
    const scheduler = new Scheduler(factory);
    const send = (method: string, path: string, body?: unknown) =>
      api.request(`/f/default${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const error = async (response: Response, status: number) => {
      assert.equal(response.status, status);
      return (
        (await response.json()) as {
          error: { code: string; message: string; problems?: unknown[] };
        }
      ).error;
    };
    const read = async () =>
      (
        (await (
          await api.request("/f/default/automations")
        ).json()) as AutomationDto[]
      ).find((a) => a.name === "nightly-report");
    const folder = join(root, "automations/nightly-report");
    const nightly = {
      name: "nightly-report",
      displayName: "Nightly report",
      trigger: { kind: "schedule", cron: "0 3 * * *" },
      agent: "foreman",
      instructions: "Report the night.",
      enabled: true,
    };

    // Refused before anything is written: a bad name, a missing agent, a bad cron.
    assert.equal(
      (
        await error(
          await send("POST", "/automations", { ...nightly, name: "Nightly" }),
          400,
        )
      ).code,
      "invalid_input",
    );
    const ghost = await error(
      await send("POST", "/automations", { ...nightly, agent: "ghost" }),
      422,
    );
    assert.equal(ghost.code, "invalid_definition");
    assert.equal(ghost.problems?.length, 1);
    await error(
      await send("POST", "/automations", {
        ...nightly,
        trigger: { kind: "schedule", cron: "every night" },
      }),
      422,
    );
    await assert.rejects(stat(folder));

    const created = await send("POST", "/automations", nightly);
    assert.equal(created.status, 201);
    assert.deepEqual(
      { ...((await created.json()) as object), warnings: [] },
      { name: "nightly-report", ok: true, errors: [], warnings: [] },
    );
    const listed = await read();
    assert.equal(listed?.displayName, "Nightly report");
    assert.equal(listed?.enabled, true);
    assert.equal(listed?.agent, "foreman");
    assert.equal(listed?.instructions, "Report the night.");
    assert.deepEqual(
      listed?.triggers.map((t) => [t.provider, t.event, t.cron]),
      [["schedule", "cron_fired", "0 3 * * *"]],
    );
    // 03:00 UTC: the new schedule fires on the fake clock.
    scheduler.tick(new Date("2026-11-27T03:00:10Z"));
    const fired = store.automationHistory("nightly-report");
    assert.equal(fired.count, 1);
    assert.equal(fired.items[0]?.source, "schedule");

    // A taken name is refused and the existing file is untouched.
    const path = join(folder, "automation.md");
    const before = await readFile(path, "utf8");
    const taken = await error(
      await send("POST", "/automations", {
        ...nightly,
        displayName: "Other",
        trigger: { kind: "telegram" },
      }),
      409,
    );
    assert.deepEqual(taken, {
      code: "conflict",
      message: "automations/nightly-report already exists; choose another name",
    });
    assert.equal(await readFile(path, "utf8"), before);

    // A delete from a stale drawer is a conflict.
    const revision = listed?.revision ?? "";
    await writeFile(path, before.replace("the night", "last night"));
    assert.equal(
      (
        await error(
          await send("DELETE", "/automations/nightly-report", { revision }),
          409,
        )
      ).code,
      "conflict",
    );
    assert.ok(await stat(path));
    assert.equal(
      (await send("DELETE", "/automations/missing", { revision })).status,
      404,
    );
    assert.equal(
      (await send("DELETE", "/automations/nightly-report", {})).status,
      400,
    );

    await factory.reloadDefinition();
    const deleted = await send("DELETE", "/automations/nightly-report", {
      revision: (await read())?.revision,
    });
    assert.equal(deleted.status, 200);
    assert.equal(((await deleted.json()) as { ok: boolean }).ok, true);
    await assert.rejects(stat(folder));
    assert.equal(await read(), undefined);
    // It no longer fires, and the work item it created stays.
    scheduler.tick(new Date("2026-11-28T03:00:10Z"));
    assert.equal(store.automationHistory("nightly-report").count, 1);
    assert.equal(
      store.item(fired.items[0]?.id ?? 0)?.automation,
      "nightly-report",
    );
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the daily digest ships disabled; enabled, it posts the all-factories report to Home on weekdays at 09:00 WIB (02:00 UTC), once, with no Work Item or Run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-automations-"));
  const root = join(dir, "factory");
  await cp("factory", root, { recursive: true });
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: () => ({ ...stubFactorySeed(), definition_dir: root }),
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_DATA_DIR: dir }),
  );
  const factory = registry.default;
  factory.pump = async () => {};
  try {
    assert.ok((await factory.reloadDefinition())?.ok);
    const api = createApi(registry, factory.config);
    const scheduler = new Scheduler(factory, {
      report: (now) => readReport(store, {}, now),
    });
    const digest = async () =>
      (
        (await (
          await api.request("/f/default/automations")
        ).json()) as AutomationDto[]
      ).find((a) => a.name === "daily-digest");
    const counts = () =>
      store.db
        .prepare(
          "SELECT (SELECT COUNT(*) FROM work_items) AS items, (SELECT COUNT(*) FROM runs) AS runs",
        )
        .get();
    const home = () => store.repos.conversations.feed(null);
    const before = counts();

    const shipped = await digest();
    assert.equal(shipped?.displayName, "Daily digest");
    assert.equal(shipped?.enabled, false);
    assert.equal(shipped?.triggers[0]?.cron, "0 2 * * 1-5");
    // Disabled, it posts nothing.
    scheduler.tick(new Date("2026-12-16T02:00:05Z"));
    assert.equal(home().length, 0);

    const enabled = await api.request("/f/default/automations/daily-digest", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, revision: shipped?.revision }),
    });
    assert.equal(enabled.status, 200);
    // Wednesday 09:00 WIB: one post in Home, the report of every factory.
    scheduler.tick(new Date("2026-12-16T02:00:05Z"));
    scheduler.tick(new Date("2026-12-16T02:00:35Z"));
    const posts = home();
    assert.equal(posts.length, 1);
    assert.equal(posts[0]?.title, "Daily digest · Wed 16 Dec");
    const messages = store.repos.conversations.messages(posts[0]?.id ?? 0);
    assert.deepEqual(
      messages.map((m) => [m.author, m.body]),
      [["nakara", "Daily digest"]],
    );
    const report = JSON.parse(messages[0]?.meta ?? "{}").report;
    assert.equal(report.scope, "all");
    assert.equal(report.at, "2026-12-16T02:00:05.000Z");
    // The feed shows it as a report post.
    const feed = (await (
      await api.request("/conversations?home=1")
    ).json()) as {
      conversations: { report: unknown }[];
    };
    assert.deepEqual(feed.conversations[0]?.report, report);
    // Not on Saturday, nor at another minute.
    scheduler.tick(new Date("2026-12-19T02:00:05Z"));
    scheduler.tick(new Date("2026-12-16T02:01:05Z"));
    assert.equal(home().length, 1);
    assert.deepEqual(counts(), before);
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a conversation automation fires one Conversation in its factory, the Foreman asked to post first, and no Work Item (#151)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-automations-"));
  const root = join(dir, "factory");
  await cp("factory", root, { recursive: true });
  const store = new Store(":memory:", {
    defaultBudgetUsd: 15,
    factory: () => ({ ...stubFactorySeed(), definition_dir: root }),
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({ NAKARA_DATA_DIR: dir }),
  );
  registry.pump = async () => {};
  const factory = registry.default;
  factory.pump = async () => {};
  try {
    assert.ok((await factory.reloadDefinition())?.ok);
    const api = createApi(registry, factory.config);
    const scheduler = new Scheduler(factory);
    const listed = async () =>
      (await (
        await api.request("/f/default/automations")
      ).json()) as AutomationDto[];
    // The page shows each automation's action; the two templates talk first.
    const actions = Object.fromEntries(
      (await listed()).map((a) => [a.name, a.action]),
    );
    assert.equal(actions["dependency-audit"], "conversation");
    assert.equal(actions["ci-red-default-branch"], "conversation");
    assert.equal(actions["daily-digest"], "report");
    assert.equal(actions["issue-labeled"], "work_item");

    const audit = (await listed()).find((a) => a.name === "dependency-audit");
    assert.equal(audit?.enabled, false);
    const enabled = await api.request(
      "/f/default/automations/dependency-audit",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, revision: audit?.revision }),
      },
    );
    assert.equal(enabled.status, 200);
    const items = () => store.items().length;
    const before = items();
    // Monday 03:00 UTC, ticked twice in the minute: one Conversation.
    scheduler.tick(new Date("2026-12-14T03:00:05Z"));
    scheduler.tick(new Date("2026-12-14T03:00:35Z"));
    const feed = store.repos.conversations.feed(factory.record?.id ?? 0);
    assert.equal(feed.length, 1);
    assert.equal(feed[0]?.title, "Dependency audit · Mon 14 Dec");
    const id = feed[0]?.id ?? 0;
    const [trigger, ...rest] = store.repos.conversations.messages(id);
    assert.equal(rest.length, 0);
    assert.equal(trigger?.author, "nakara");
    assert.match(trigger?.body ?? "", /^Dependency audit fired/);
    // Its instructions, for the Foreman to act on read-only.
    assert.match(trigger?.body ?? "", /audit the\s+dependencies/);
    const turns = store.repos.runs.conversationTurns(id);
    assert.deepEqual(
      turns.map((t) => [t.status, t.factory_id]),
      [["queued", factory.record?.id]],
    );
    assert.equal(items(), before);
    // Another week, another Conversation.
    scheduler.tick(new Date("2026-12-21T03:00:05Z"));
    assert.equal(
      store.repos.conversations.feed(factory.record?.id ?? 0).length,
      2,
    );
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
