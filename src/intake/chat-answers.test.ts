import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadConfig } from "../config.ts";
import { Store, stubFactorySeed } from "../db.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import { makeOfferedWorkItems, withRefLinks } from "./chat-answers.ts";

test("c#12 in an answer links to its page in a chat; code keeps it; no public URL, no change (#184)", () => {
  assert.equal(
    withRefLinks(
      "Built on c#12, see `c#13` and\n```\nc#14\n```",
      "https://n.example",
    ),
    "Built on [c#12](https://n.example/c/12), see `c#13` and\n```\nc#14\n```",
  );
  assert.equal(withRefLinks("Built on c#12", undefined), "Built on c#12");
});

test("a chat's button makes a diamond across two factories with its links and one link group; an old offer still makes a chain (#46)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-chat-offer-"));
  // Creating a Work Item leaves a write behind that may still be running.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const docsDir = join(dir, "docs-factory");
  await cp("factory", docsDir, { recursive: true });
  // Its own repository: a repository belongs to at most one factory.
  const yaml = join(docsDir, "factory.yaml");
  await writeFile(
    yaml,
    (await readFile(yaml, "utf8")).replace(
      /repositories:\n(?: {2}- .*\n(?: {4}.*\n)*)+/,
      "repositories:\n  - owner: acme\n    name: docs\n",
    ),
  );
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  t.after(() => store.close());
  const main = store.repos.factories.defaultFactory();
  const docs = store.repos.factories.createFactory({
    ...stubFactorySeed(),
    slug: "docs",
    name: "Docs",
    definition_dir: docsDir,
  });
  const registry = new FactoryRegistry(
    store,
    loadConfig({
      NAKARA_DATA_DIR: join(dir, "data"),
      NAKARA_BACKUP_DIR: join(dir, "backups"),
    }),
  );
  registry.pump = async () => {};
  for (const factory of registry.factories)
    assert.ok((await factory.reloadDefinition()).ok);
  const { id } = store.repos.conversations.start(
    main.id,
    "Ledger",
  ).conversation;
  const turn = store.repos.runs.createConversationTurn({
    conversation_id: id,
    factory_id: main.id,
    agent: "foreman",
    harness: "claude",
    model: null,
    input: "Ledger",
    session_id: null,
  });
  const press = async (waiting: object[]) => {
    store.repos.conversations.addMessage(id, {
      author: "foreman",
      factoryId: main.id,
      runId: turn.id,
      body: "Four parts.",
      meta: {
        offer: {
          title: "Schema",
          factory: main.slug,
          repository: null,
          summary: "s",
          waiting,
        },
      },
    });
    const answer = store.repos.conversations.messages(id).at(-1);
    return makeOfferedWorkItems(registry, answer?.id ?? 0);
  };
  const part = (title: string, waitsFor?: unknown, factory = main.slug) => ({
    title,
    factory,
    repository: null,
    summary: "s",
    ...(waitsFor !== undefined && { waitsFor }),
  });
  const shape = (made: Awaited<ReturnType<typeof press>>) => {
    assert.ok(made.ok);
    const ids = made.items.map((m) => m.id);
    return ids.map((n) => ({
      waits: store.repos.items
        .links(n)
        .waitsFor.map((l) => ids.indexOf(l.id) + 1),
      group: ids.indexOf(store.item(n)?.link_group ?? 0) + 1,
      factory: store.item(n)?.factory_id,
    }));
  };
  assert.deepEqual(
    shape(
      await press([
        part("API", [1]),
        part("Docs", [1], "docs"),
        part("Page", [2, 3]),
      ]),
    ),
    [
      { waits: [], group: 1, factory: main.id },
      { waits: [1], group: 1, factory: main.id },
      { waits: [1], group: 1, factory: docs.id },
      { waits: [2, 3], group: 1, factory: main.id },
    ],
  );
  assert.deepEqual(
    shape(await press([part("API"), part("Page")])).map((s) => s.waits),
    [[], [1], [2]],
  );
  const before = store.items().length;
  const refused = await press([part("API", [2])]);
  assert.equal(refused.ok ? 0 : refused.status, 400);
  assert.equal(store.items().length, before);
});
