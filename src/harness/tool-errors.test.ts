import assert from "node:assert/strict";
import { test } from "node:test";

import { toolErrors, toolUses } from "./claude.ts";

test("a failed tool call is named by its id: claude's tool_result and pi's tool_execution_end (#243)", () => {
  const seen = new Set<string>();
  const names = new Map<string, string>();
  const use = JSON.stringify({
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", id: "t1", name: "mcp__sentry__search_issues" },
        { type: "tool_use", id: "t2", name: "mcp__sentry__whoami" },
      ],
    },
  });
  assert.deepEqual(toolUses(use, seen, names), [
    "mcp__sentry__search_issues",
    "mcp__sentry__whoami",
  ]);
  const result = JSON.stringify({
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "t1", is_error: true },
        { type: "tool_result", tool_use_id: "t2", is_error: false },
      ],
    },
  });
  assert.deepEqual(toolErrors(result, names), ["mcp__sentry__search_issues"]);

  toolUses(
    JSON.stringify({
      type: "tool_execution_start",
      toolCallId: "p1",
      toolName: "mcp__linear__list_issues",
    }),
    seen,
    names,
  );
  assert.deepEqual(
    toolErrors(
      JSON.stringify({
        type: "tool_execution_end",
        toolCallId: "p1",
        isError: true,
      }),
      names,
    ),
    ["mcp__linear__list_issues"],
  );
  assert.deepEqual(toolErrors("not json is_error", names), []);
});
