import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type TestContext, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { IndexedConversation } from "./conversation-search.ts";
import type { ConversationSnapshot } from "./types.ts";

const SERVER = fileURLToPath(new URL("./conversationMcp.ts", import.meta.url));

const item = (
  id: number,
  stage: string,
): ConversationSnapshot["items"][number] => ({
  id,
  title: `Item ${id}`,
  stage,
  status: "active",
  repo: null,
  costUsd: 1,
  budgetUsd: 15,
  issueUrl: null,
  prUrl: null,
  createdAt: "t",
  updatedAt: "t",
  request: `Request ${id}`,
});

async function connect(
  t: TestContext,
  extra: Partial<ConversationSnapshot> = {},
  conversations: IndexedConversation[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), "nakara-conversation-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, "state.json");
  const snapshot: ConversationSnapshot = {
    factory: { slug: "nakara", name: "Nakara" },
    repositories: ["acme/widgets", "acme/gadgets"],
    // Every factory a linked offer may name (#148).
    factories: [
      { slug: "nakara", repositories: ["acme/widgets", "acme/gadgets"] },
      { slug: "ledger", repositories: ["acme/ledger"] },
    ],
    dailyBudget: { capUsd: 20, spentUsd: 3.5 },
    items: [item(3, "implement"), item(2, "review"), item(1, "complete")],
    agents: [{ name: "implement", type: "IMPLEMENT", description: "Builds" }],
    ...extra,
  };
  writeFileSync(state, JSON.stringify(snapshot));
  const index = join(dir, "conversations.json");
  writeFileSync(index, JSON.stringify(conversations));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: {
        NAKARA_STATE: state,
        NAKARA_OFFER: join(dir, "offer.json"),
        NAKARA_ACTIONS: join(dir, "actions.json"),
        NAKARA_CONVERSATIONS: index,
      },
    }),
  );
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { text: string }[];
    return { error: result.isError === true, text: content?.text ?? "" };
  };
  const left = (name: string) => {
    const path = join(dir, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  };
  const offer = () => left("offer.json");
  const actions = () => left("actions.json");
  return { client, call, offer, actions };
}

test("the conversation server offers reads, and an offer that creates nothing", async (t) => {
  const { client } = await connect(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "factory_status",
    "get_conversation",
    "get_work_item",
    "github_status",
    "list_pull_requests",
    "list_work_items",
    "needs_attention",
    "offer_actions",
    "offer_work_item",
    "search_conversations",
  ]);
});

test("offer_work_item records one offer for the turn, the last one made", async (t) => {
  const { call, offer } = await connect(t);
  assert.equal(offer(), null);
  const first = await call("offer_work_item", {
    title: "Retry failed imports",
    repository: "acme/widgets",
    summary: "Imports that fail are dropped; retry them twice.",
  });
  assert.equal(first.error, false);
  assert.match(first.text, /Make it a Work Item/);
  await call("offer_work_item", {
    title: "Retry failed imports, with backoff",
    summary: "Retry twice, with backoff.",
  });
  assert.deepEqual(offer(), {
    title: "Retry failed imports, with backoff",
    repository: null,
    summary: "Retry twice, with backoff.",
  });
  // Only the factory's repositories; a refused offer leaves the last one.
  const refused = await call("offer_work_item", {
    title: "Elsewhere",
    repository: "other/repo",
    summary: "s",
  });
  assert.equal(refused.error, true);
  assert.match(refused.text, /acme\/widgets, acme\/gadgets/);
  assert.equal(offer().title, "Retry failed imports, with backoff");
});

test("it answers from the turn's snapshot", async (t) => {
  const { call } = await connect(t);
  const status = JSON.parse((await call("factory_status")).text);
  assert.deepEqual(status.open, {
    total: 2,
    byStage: { implement: 1, review: 1 },
  });
  assert.deepEqual(status.dailyBudget, { capUsd: 20, spentUsd: 3.5 });
  const open = JSON.parse((await call("list_work_items", { open: true })).text);
  assert.deepEqual(
    open.map((i: { id: number }) => i.id),
    [3, 2],
  );
  assert.equal(open[0].request, undefined);
  const one = JSON.parse((await call("get_work_item", { id: 1 })).text);
  assert.equal(one.request, "Request 1");
  const missing = await call("get_work_item", { id: 99 });
  assert.ok(missing.error);
  assert.match(missing.text, /No Work Item #99/);
});

test("offer_work_item offers linked Work Items in order: each in `waiting` waits for the one before, possibly in another factory (#148)", async (t) => {
  const { call, offer } = await connect(t);
  const made = await call("offer_work_item", {
    title: "Ledger API for balances",
    factory: "ledger",
    repository: "acme/ledger",
    summary: "Expose balances.",
    waiting: [
      {
        title: "Show balances in widgets",
        repository: "acme/widgets",
        summary: "Read the new API.",
      },
    ],
  });
  assert.equal(made.error, false, made.text);
  assert.deepEqual(offer(), {
    title: "Ledger API for balances",
    factory: "ledger",
    repository: "acme/ledger",
    summary: "Expose balances.",
    waiting: [
      {
        title: "Show balances in widgets",
        factory: "nakara",
        repository: "acme/widgets",
        summary: "Read the new API.",
      },
    ],
  });
  // An unknown factory, or a repository of another factory, is refused.
  for (const bad of [
    { factory: "nope" },
    { factory: "ledger", repository: "acme/widgets" },
  ]) {
    const refused = await call("offer_work_item", {
      title: "Ledger API for balances",
      summary: "s",
      ...bad,
    });
    assert.equal(refused.error, true);
  }
  assert.equal(offer().waiting.length, 1);
});

test("offer_work_item keeps what each entry waits for, up to 8 in all, and refuses a whole offer with one wrong link (#46)", async (t) => {
  const { call, offer } = await connect(t);
  const make = (links: unknown[]) =>
    call("offer_work_item", {
      title: "Entry 1",
      summary: "s",
      waiting: links.map((waitsFor, i) => ({
        title: `Entry ${i + 2}`,
        summary: "s",
        ...(waitsFor !== undefined && { waitsFor }),
      })),
    });
  const seven = [undefined, [], [1], [2, 3], [1, 4], [], [6, 7]];
  const made = await make(seven);
  assert.equal(made.error, false, made.text);
  assert.match(made.text, /Offered 8 linked Work Items/);
  const kept = () =>
    offer().waiting.map((e: { waitsFor?: number[] }) => e.waitsFor);
  assert.deepEqual(kept(), seven);

  assert.equal((await make([...seven, []])).error, true);
  for (const bad of [[3], [4], [0], [1.5], ["1"], [1, 1]]) {
    const refused = await make([[1], bad]);
    assert.equal(refused.error, true, JSON.stringify(bad));
  }
  assert.match((await make([[1], [4]])).text, /Entry 3 cannot wait for 4/);
  // What was offered before stays.
  assert.deepEqual(kept(), seven);
});

const pr = (
  repo: string,
  number: number,
  workItem: { id: number; title: string } | null = null,
): NonNullable<ConversationSnapshot["github"]>["pullRequests"][number] => ({
  repo,
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  author: "someone",
  draft: false,
  checks: "passing",
  reviewDecision: "REVIEW_REQUIRED",
  reviewRequested: ["operator"],
  updatedAt: "t",
  workItem,
});

const GITHUB: ConversationSnapshot["github"] = {
  readAt: "2026-12-14T09:20:00Z",
  pullRequests: [
    pr("acme/widgets", 12, { id: 3, title: "Item 3" }),
    pr("acme/gadgets", 4),
  ],
  unreadable: [{ repo: "acme/ledger", error: "HTTP 404: Not Found" }],
  truncated: ["acme/gadgets"],
  lastPoll: {
    at: "2026-12-14T09:20:23Z",
    error: "item 7: gh: Bad credentials",
  },
};

test("list_pull_requests answers which pull requests are open, each with its Work Item, and says what it could not read (#178)", async (t) => {
  const { call } = await connect(t, { github: GITHUB });
  const all = JSON.parse((await call("list_pull_requests")).text);
  assert.equal(all.readAt, "2026-12-14T09:20:00Z");
  assert.equal(typeof all.readMinutesAgo, "number");
  assert.deepEqual(
    all.pullRequests.map((p: { url: string; workItem: unknown }) => [
      p.url,
      p.workItem,
    ]),
    [
      ["https://github.com/acme/widgets/pull/12", { id: 3, title: "Item 3" }],
      ["https://github.com/acme/gadgets/pull/4", null],
    ],
  );
  assert.deepEqual(all.unreadable, [
    { repo: "acme/ledger", error: "HTTP 404: Not Found" },
  ]);
  // Lists cut off at gh's limit: not every open PR.
  assert.deepEqual(all.truncated, ["acme/gadgets"]);
  const one = JSON.parse(
    (await call("list_pull_requests", { repository: "acme/gadgets" })).text,
  );
  assert.deepEqual(
    one.pullRequests.map((p: { number: number }) => p.number),
    [4],
  );
});

test("github_status gives the last GitHub poll and its error (#178)", async (t) => {
  const { call } = await connect(t, { github: GITHUB });
  assert.deepEqual(JSON.parse((await call("github_status")).text), {
    lastPoll: {
      at: "2026-12-14T09:20:23Z",
      error: "item 7: gh: Bad credentials",
    },
    unreadable: [{ repo: "acme/ledger", error: "HTTP 404: Not Found" }],
  });
});

test("without GitHub in the snapshot, the GitHub tools say so instead of answering empty (#178)", async (t) => {
  const { call } = await connect(t);
  const listed = await call("list_pull_requests");
  assert.equal(listed.error, true);
  assert.match(listed.text, /no GitHub read/);
});

test("search_conversations and get_conversation answer from the turn's index (#184)", async (t) => {
  const { call } = await connect(t, {}, [
    {
      id: 12,
      title: "Onboarding brainstorm",
      factory: "nakara",
      createdAt: "2026-12-19T09:00:00Z",
      updatedAt: "2026-12-19T10:00:00Z",
      archived: true,
      workItems: [4],
      transcript: "**Operator:** ide soal onboarding: a checklist",
    },
  ]);
  const found = JSON.parse(
    (await call("search_conversations", { query: "onboarding" })).text,
  );
  assert.equal(found.searched, 1);
  assert.deepEqual(
    found.hits.map((h: { ref: string; archived: boolean }) => [
      h.ref,
      h.archived,
    ]),
    [["c#12", true]],
  );
  const none = JSON.parse(
    (await call("search_conversations", { query: "pizza" })).text,
  );
  assert.match(none.note, /try fewer or other words/);
  const read = JSON.parse((await call("get_conversation", { id: 12 })).text);
  assert.equal(read.ref, "c#12");
  assert.match(read.transcript, /a checklist/);
  const missing = await call("get_conversation", { id: 99 });
  assert.equal(missing.error, true);
  assert.match(missing.text, /no Conversation c#99 you can read/);
});

const talk = (id: number, archived: boolean, factory: string | null) => ({
  id,
  title: `Talk ${id}`,
  factory,
  createdAt: "2026-12-20",
  updatedAt: "2026-12-20",
  archived,
  workItems: [],
  transcript: "",
});

test("offer_actions leaves the actions for the host, and refuses what each does not apply to", async (t) => {
  const { call, actions } = await connect(t, {}, [
    talk(1, true, "nakara"),
    talk(2, false, "nakara"),
    talk(3, true, null),
  ]);
  const offer = (action: Record<string, unknown>) =>
    call("offer_actions", { actions: [{ reason: "Why", ...action }] });
  for (const [action, why] of [
    [{ kind: "delete_conversations", conversations: [2] }, /not archived/],
    [{ kind: "archive_conversations", conversations: [1] }, /already archived/],
    [{ kind: "delete_conversations", conversations: [3] }, /this factory/],
    [{ kind: "cancel", workItem: 1 }, /closed/],
    [{ kind: "retry", workItem: 3 }, /nothing to retry/],
    [{ kind: "stop", workItem: 99 }, /no Work Item #99/],
    [{ kind: "merge", workItem: 3 }, /./],
  ] as const) {
    const refused = await offer(action);
    assert.equal(refused.error, true, JSON.stringify(action));
    assert.match(refused.text, why);
  }
  assert.equal(actions(), null);
  const made = await offer({
    kind: "delete_conversations",
    conversations: [1],
  });
  assert.equal(made.error, false);
  assert.match(made.text, /Nothing is done until the Operator presses it/);
  assert.deepEqual(actions(), [
    { kind: "delete_conversations", conversations: [1], reason: "Why" },
  ]);
});

test("needs_attention lists only the open items that need a person, each with why", async (t) => {
  const { call } = await connect(t, {
    items: [
      {
        ...item(4, "spec"),
        waitsOnOperator: { kind: "spec", prompt: "Approve?", since: "t" },
      },
      {
        ...item(3, "implement"),
        costUsd: 13,
        failedRun: { agent: "implement", error: "boom" },
      },
      item(2, "review"),
      { ...item(1, "complete"), status: "paused" },
    ],
  });
  const { items } = JSON.parse((await call("needs_attention")).text);
  assert.deepEqual(
    items.map((i: { id: number; why: string[] }) => [i.id, i.why]),
    [
      [4, ["a Spec waits for the Operator's approval"]],
      [
        3,
        [
          "the last implement run failed",
          "it spent $13.00 of its $15.00 budget",
        ],
      ],
    ],
  );
});
