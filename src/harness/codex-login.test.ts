import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type TestContext, test } from "node:test";

import { CodexLogin, parseDeviceLogin } from "./codex-login.ts";

// What codex-cli 0.151 printed for `codex login --device-auth`, colours included.
const PRINTED =
  "\nWelcome to Codex [v\u001b[90m0.151.0\u001b[0m]\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mRH9N-8GXE2\u001b[0m\n";

test("the device link and code are read from what codex printed", () => {
  assert.deepEqual(parseDeviceLogin(PRINTED), {
    url: "https://auth.openai.com/codex/device",
    code: "RH9N-8GXE2",
  });
  assert.deepEqual(parseDeviceLogin("Welcome to Codex"), {
    url: null,
    code: null,
  });
});

/** A fake CLI: its output and exit are driven by the test. */
function fakeCli() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  Object.assign(child, {
    stdout,
    stderr: new PassThrough(),
    killed: false,
    kill: () => {
      child.emit("close", null);
      return true;
    },
  });
  return { child, stdout };
}

function setup(t: TestContext, timeoutMs?: number) {
  const home = mkdtempSync(join(tmpdir(), "nakara-codex-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const spawned: { bin: string; home: string }[] = [];
  let cli = fakeCli();
  let loggedIn = 0;
  const login = new CodexLogin({
    codexBin: "codex",
    codexHome: join(home, "codex"),
    onLoggedIn: () => loggedIn++,
    spawn: (bin, h) => {
      spawned.push({ bin, home: h });
      cli = fakeCli();
      return cli.child;
    },
    timeoutMs,
  });
  return { login, spawned, cli: () => cli, loggedIn: () => loggedIn, home };
}

const tick = () => new Promise((r) => setImmediate(r));

test("a login shows its link and code, runs once at a time, and succeeds when codex exits 0", async (t) => {
  const s = setup(t);
  assert.equal(s.login.read().status, "idle");
  assert.equal(s.login.start().status, "starting");
  s.cli().stdout.write(PRINTED);
  await tick();
  const waiting = s.login.read();
  assert.deepEqual(
    [waiting.status, waiting.url, waiting.code],
    ["waiting", "https://auth.openai.com/codex/device", "RH9N-8GXE2"],
  );
  // A second start returns the running login instead of spawning another.
  assert.equal(s.login.start().code, "RH9N-8GXE2");
  assert.equal(s.spawned.length, 1);
  assert.equal(s.spawned[0]?.home, join(s.home, "codex"));

  s.cli().child.emit("close", 0);
  assert.equal(s.login.read().status, "succeeded");
  assert.equal(s.loggedIn(), 1);
});

test("a failed, cancelled or expired login says so and forgets its code", async (t) => {
  const s = setup(t, 50);
  s.login.start();
  s.cli().stdout.write(`${PRINTED}\nError: device code expired\n`);
  await tick();
  s.cli().child.emit("close", 1);
  assert.deepEqual(
    [s.login.read().status, s.login.read().error, s.login.read().code],
    ["failed", "Error: device code expired", null],
  );

  s.login.start();
  s.cli().stdout.write(PRINTED);
  await tick();
  assert.equal(s.login.cancel().status, "cancelled");
  assert.equal(s.login.read().code, null);

  s.login.start();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(s.login.read().status, "failed");
  assert.match(s.login.read().error ?? "", /expired/);
  assert.equal(s.loggedIn(), 0);
});
