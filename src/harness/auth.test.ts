import assert from "node:assert/strict";
import { test } from "node:test";

import { isAuthFailure } from "./auth.ts";

test("a harness's login failure is recognised in its own words, and only for its harness", () => {
  for (const error of [
    "workspace routing discovery unauthorized (401)",
    "Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.",
    "unexpected status 401 Unauthorized: Missing bearer",
  ])
    assert.equal(isAuthFailure("codex", error), true, error);
  for (const error of [
    "Invalid API key · Please run /login",
    "OAuth token has expired. Please obtain a new token or refresh your existing token.",
    'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}',
  ])
    assert.equal(isAuthFailure("claude", error), true, error);
  for (const [harness, error] of [
    ["codex", "You've hit your usage limit."],
    ["codex", "exit code 1"],
    ["claude", "Claude AI usage limit reached|1700000000"],
    ["qwen", "unauthorized (401)"],
    ["codex", null],
  ] as const)
    assert.equal(isAuthFailure(harness, error), false, String(error));
});
