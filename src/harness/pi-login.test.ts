import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { CliLogin } from "./cli-login.ts";
import { parsePiLogin, spawnPiLogin } from "./pi-login.ts";

// What pi 1.10 printed for `pi auth login <provider> --no-browser` under `script`.
const ANTHROPIC =
  "Select Anthropic login method: Copy code login (headless)\r\nOpen this URL to sign in:\r\n  https://claude.ai/oauth/authorize?code=true&state=s1\r\nComplete login in your browser, then copy the code Anthropic shows and paste it here.\r\nPaste the code Anthropic shows after you sign in: (code#state): ";
const CODEX =
  "Select OpenAI Codex login method: Device code login (headless)\r\nOpen https://auth.openai.com/codex/device and enter code: 2FQU-1XGSC\r\nWaiting for authentication...\r\n";

test("pi's sign-in link, device code and paste prompt are read from what it printed", () => {
  assert.deepEqual(parsePiLogin(ANTHROPIC), {
    url: "https://claude.ai/oauth/authorize?code=true&state=s1",
    code: null,
    paste: true,
  });
  assert.deepEqual(parsePiLogin(CODEX), {
    url: "https://auth.openai.com/codex/device",
    code: "2FQU-1XGSC",
    paste: false,
  });
  assert.deepEqual(parsePiLogin("Select Anthropic login method"), {
    url: null,
    code: null,
    paste: false,
  });
});

test("a provider name that is not pi's never reaches the shell", () => {
  for (const bad of ["anthropic; rm -rf ~", "", "Anthropic", "a b"])
    assert.throws(() => spawnPiLogin("pi", "/tmp/x", bad), /not a pi provider/);
});

test("a pi login takes the pasted code once, and an error never repeats it", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "nakara-pi-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  let typed = "";
  stdin.on("data", (d) => {
    typed += d.toString();
  });
  Object.assign(child, { stdout, stdin, stderr: new PassThrough() });
  const spawned: (string | null)[] = [];
  const login = new CliLogin({
    bin: "pi",
    home,
    onLoggedIn: () => {},
    spawn: (_bin, _home, provider) => {
      spawned.push(provider);
      return child;
    },
    parse: parsePiLogin,
  });

  // Nothing to paste into before pi asks.
  assert.equal(login.submit("early").paste, false);
  login.start("anthropic");
  assert.deepEqual(spawned, ["anthropic"]);
  stdout.write(ANTHROPIC);
  await new Promise((r) => setImmediate(r));
  const waiting = login.read();
  assert.deepEqual(
    [waiting.status, waiting.provider, waiting.paste, waiting.code],
    ["waiting", "anthropic", true, null],
  );

  assert.equal(login.submit("  secret-code#s1 ").paste, false);
  // Once only: a second paste is not typed.
  login.submit("again");
  await new Promise((r) => setImmediate(r));
  assert.equal(typed, "secret-code#s1\r");

  // The terminal echoed the code; the error shown does not.
  stdout.write(
    "secret-code#s1\r\nFailed to log in to Anthropic: bad code secret-code#s1\r\n",
  );
  await new Promise((r) => setImmediate(r));
  child.emit("close", 1);
  const failed = login.read();
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "Failed to log in to Anthropic: bad code …");
});
