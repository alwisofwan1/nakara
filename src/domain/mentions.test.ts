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
    { factories: ["harbor", "ledger"], agents: [], unknown: [] },
  );
});

test("a name that is no factory or agent is unknown; an email or a word in code is no mention", () => {
  assert.deepEqual(
    parseMentions(
      "ask @nobody, mail ops@harbor.io, or run `@ledger sync`\n```\n@nakara\n```",
      known,
    ),
    { factories: [], agents: [], unknown: ["nobody"] },
  );
});

test("mentions read any case and drop the punctuation after them", () => {
  assert.deepEqual(parseMentions("(@Harbor), @LEDGER? @nakara.", known), {
    factories: ["harbor", "ledger", "nakara"],
    agents: [],
    unknown: [],
  });
});

test("an agent's name is an agent mention; a factory of the same name wins", () => {
  assert.deepEqual(parseMentions("@review this, @implement, @harbor", known), {
    factories: ["harbor"],
    agents: ["review", "implement"],
    unknown: [],
  });
});

test("a Slack user tag <@U0123> is no mention", () => {
  assert.deepEqual(parseMentions("<@U0123ABCD> and <@W0456> @review", known), {
    factories: [],
    agents: ["review"],
    unknown: [],
  });
});
