import assert from "node:assert/strict";
import { test } from "node:test";

import { withRefLinks } from "./chat-answers.ts";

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
