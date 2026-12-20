import assert from "node:assert/strict";
import { test } from "node:test";

import { conversationRefs } from "./conversation-refs.ts";

test("c#12 is a reference as a word, once each, in order; abc#12 and #c#4 are not", () => {
  assert.deepEqual(
    conversationRefs("lanjutkan c#12 dan c#3, lagi c#12"),
    [12, 3],
  );
  assert.deepEqual(conversationRefs("abc#12 #c#4 #12 c#"), []);
});
