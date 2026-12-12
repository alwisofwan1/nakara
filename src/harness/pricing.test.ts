import assert from "node:assert/strict";
import { test } from "node:test";

import { StreamCost, usageCost } from "./pricing.ts";

// Usage from a real `claude -p --include-partial-messages` turn on Haiku 5.5
// (CLI 2.1.346), whose result reported total_cost_usd 0.00321841: its cache
// was written at the 1-hour rate.
const usage = {
  input_tokens: 2,
  cache_creation_input_tokens: 15122,
  cache_read_input_tokens: 12731,
  cache_creation: {
    ephemeral_5m_input_tokens: 0,
    ephemeral_1h_input_tokens: 15122,
  },
  output_tokens: 133,
};

test("1-hour cache writes are priced at their own rate, matching the CLI's total", () => {
  assert.ok(
    Math.abs(usageCost("claude-haiku-5-5", usage) - 0.00321841) < 1e-9,
    String(usageCost("claude-haiku-5-5", usage)),
  );
});

test("a streamed turn's usage, read from its partial messages, comes to the CLI's total", () => {
  const { cache_creation, ...start } = usage;
  const cost = new StreamCost();
  cost.add({
    type: "stream_event",
    event: {
      type: "message_start",
      message: {
        id: "msg_1",
        model: "claude-haiku-5-5",
        usage: { ...start, cache_creation, output_tokens: 1 },
      },
    },
  });
  // The assistant line comes mid-stream, with the usage of the start.
  cost.add({
    type: "assistant",
    message: {
      id: "msg_1",
      model: "claude-haiku-5-5",
      usage: { ...start, cache_creation, output_tokens: 1 },
    },
  });
  // message_delta repeats the inputs and counts all output so far.
  cost.add({
    type: "stream_event",
    event: { type: "message_delta", usage: { ...start, output_tokens: 133 } },
  });
  assert.ok(Math.abs(cost.usd - 0.00321841) < 1e-9, String(cost.usd));
});
