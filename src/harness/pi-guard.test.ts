import { test } from "node:test";
import assert from "node:assert/strict";

import { commandsOf, refusal } from "./pi-guard.ts";

const NEVER = ["Bash(gh pr merge:*)", "Bash(git push --force:*)"];

test("a pi run without an allowlist runs all but the disallowed", () => {
  const rules = { disallowed: [...NEVER, "Edit"] };
  assert.equal(refusal(rules, "bash", { command: "npm test" }), null);
  assert.equal(refusal(rules, "read", { path: "a" }), null);
  assert.match(refusal(rules, "edit", {}) ?? "", /Edit is not allowed/);
  assert.match(
    refusal(rules, "bash", { command: "gh pr merge 3 --squash" }) ?? "",
    /gh pr merge/,
  );
  // Each command of a compound line, past variables and extra spaces.
  assert.ok(
    refusal(rules, "bash", { command: "cd x && FOO=1  gh  pr merge 3" }),
  );
  assert.ok(refusal(rules, "bash", { command: "true; gh pr merge" }));
  // A prefix rule is a whole word: gh pr merged-list is another command.
  assert.equal(refusal(rules, "bash", { command: "gh pr merged-list" }), null);
});

test("an allowlisted pi run runs only the allowed tools and commands", () => {
  const rules = {
    allowed: [
      "mcp__nakara",
      "Read",
      "Bash(gh issue view:*)",
      "mcp__gh__search",
    ],
    disallowed: NEVER,
  };
  assert.equal(refusal(rules, "mcp__nakara__post_update", {}), null);
  assert.equal(refusal(rules, "mcp__gh__search", {}), null);
  assert.ok(refusal(rules, "mcp__gh__delete_repo", {}));
  assert.ok(refusal(rules, "mcp__nakaraX__post", {}));
  assert.equal(refusal(rules, "read", { path: "a" }), null);
  assert.ok(refusal(rules, "write", { path: "a" }));
  assert.equal(refusal(rules, "bash", { command: "gh issue view 4" }), null);
  assert.ok(refusal(rules, "bash", { command: "gh issue view 4 && rm -rf x" }));
  // A command hidden in a substitution or a redirection is no plain command.
  assert.ok(refusal(rules, "bash", { command: "gh issue view $(rm x)" }));
  assert.ok(refusal(rules, "bash", { command: "gh issue view 4 > out" }));
  assert.ok(refusal(rules, "bash", { command: "" }));
});

test("a shell line splits into its commands", () => {
  assert.deepEqual(commandsOf("a && b || c; d | e & f\ng"), [
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
    "g",
  ]);
  assert.deepEqual(commandsOf("A=1 B=2 gh pr merge"), ["gh pr merge"]);
});
