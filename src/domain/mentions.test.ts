import assert from "node:assert/strict";
import { test } from "node:test";

import { parseMentions } from "./mentions.ts";

const known = {
  factories: ["nakara", "harbor", "ledger"],
  agents: ["implement", "review", "harbor"],
};

test("factories are mentioned in the order they are first named, each once", () => {
  assert.deepEqual(
    parseMentions("@harbor and @ledger, then @harbor again", known),
    { factories: ["harbor", "ledger"], agents: [] },
  );
});

test("a name that is no factory or agent is no mention, nor is an email or a word in code", () => {
  assert.deepEqual(
    parseMentions(
      "ask @nobody, mail ops@harbor.io, or run `@ledger sync`\n```\n@nakara\n```",
      known,
    ),
    { factories: [], agents: [] },
  );
});

test("mentions read any case and drop the punctuation after them", () => {
  assert.deepEqual(parseMentions("(@Harbor), @LEDGER? @nakara.", known), {
    factories: ["harbor", "ledger", "nakara"],
    agents: [],
  });
});

test("an agent's name is an agent mention; a factory of the same name wins", () => {
  assert.deepEqual(parseMentions("@review this, @implement, @harbor", known), {
    factories: ["harbor"],
    agents: ["review", "implement"],
  });
});
