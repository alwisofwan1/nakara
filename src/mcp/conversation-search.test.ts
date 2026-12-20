import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fold,
  type IndexedConversation,
  searchConversations,
} from "./conversation-search.ts";

const talk = (
  id: number,
  title: string,
  transcript: string,
  updatedAt: string,
): IndexedConversation => ({
  id,
  title,
  factory: "nakara",
  createdAt: updatedAt,
  updatedAt,
  archived: false,
  workItems: [],
  transcript,
});

const index = [
  talk(
    3,
    "Release notes",
    "**Operator:** the onboarding email is late",
    "2026-12-19T10:00:00Z",
  ),
  talk(
    2,
    "Onboarding brainstorm",
    "**Operator:** ide soal onboarding: a checklist\n**Foreman:** Three steps.",
    "2026-12-18T09:00:00Z",
  ),
  talk(
    1,
    "Café menu",
    "**Operator:** fix the café page",
    "2026-12-10T09:00:00Z",
  ),
];

test("every word must match, case and accents ignored; a title match ranks first, with the matching lines", () => {
  const hits = searchConversations(index, { query: "Onboarding" });
  assert.deepEqual(
    hits.map((h) => h.ref),
    ["c#2", "c#3"],
  );
  assert.deepEqual(hits[0]?.matches, [
    "**Operator:** ide soal onboarding: a checklist",
  ]);
  assert.deepEqual(
    searchConversations(index, { query: "onboarding checklist" }).map(
      (h) => h.id,
    ),
    [2],
  );
  assert.deepEqual(
    searchConversations(index, { query: "CAFE" }).map((h) => h.id),
    [1],
  );
  assert.deepEqual(
    searchConversations(index, { query: "onboarding pizza" }),
    [],
  );
});

test("with no query the latest come first; after and before bound the last activity", () => {
  assert.deepEqual(
    searchConversations(index, {}).map((h) => h.id),
    [3, 2, 1],
  );
  assert.deepEqual(
    searchConversations(index, { after: "2026-12-18" }).map((h) => h.id),
    [3, 2],
  );
  assert.deepEqual(
    searchConversations(index, {
      before: "2026-12-19",
      query: "onboarding",
    }).map((h) => h.id),
    [2],
  );
  assert.equal(searchConversations(index, { limit: 1 }).length, 1);
});

test("a long matching line is cut around the match", () => {
  const long = `${"x ".repeat(200)}the deploy failed ${"y ".repeat(200)}`;
  const [hit] = searchConversations([talk(9, "Ops", long, "2026-12-01")], {
    query: "deploy",
  });
  assert.ok((hit?.matches[0]?.length ?? 0) <= 162);
  assert.match(hit?.matches[0] ?? "", /^….*deploy failed.*…$/);
  assert.equal(fold("Ça Va"), "ca va");
});
