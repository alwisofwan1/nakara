import assert from "node:assert/strict";
import { test } from "node:test";

import { mcpTool, writesLike } from "./write-tools.ts";

test("a tool named for a change looks like a write, in any naming style", () => {
  for (const tool of [
    "create_issue",
    "issues-update",
    "sendMessage",
    "chat_postMessage",
    "add_comment",
    "archiveProject",
    "upsert_doc",
  ])
    assert.equal(writesLike(tool), true, tool);
  for (const tool of [
    "get_issue",
    "list_issues",
    "search",
    "readFile",
    "query",
  ])
    assert.equal(writesLike(tool), false, tool);
});

test("the tool of an MCP call name", () => {
  assert.equal(mcpTool("mcp__linear__create_issue"), "create_issue");
  assert.equal(mcpTool("mcp__x__a__b"), "a__b");
  assert.equal(mcpTool("Bash"), "Bash");
});
