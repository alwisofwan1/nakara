import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runTurn } from "./claude.ts";

test("a stop that lands while the log is opened, after the first check, still spawns nothing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-spawn-abort-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = join(dir, "claude");
  await writeFile(fake, `#!/bin/sh\ntouch '${dir}/spawned'\n`);
  await chmod(fake, 0o755);
  await writeFile(join(dir, "system.md"), "");
  // Not stopped at the first check, stopped by the time of the next: the
  // abort event fired while the log file was being opened, before any listener.
  let reads = 0;
  const signal = {
    get aborted() {
      reads += 1;
      return reads > 1;
    },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as AbortSignal;
  const outcome = await runTurn(
    {
      harness: "claude",
      model: undefined,
      cwd: dir,
      prompt: "title",
      systemPromptFile: join(dir, "system.md"),
      permissionMode: "dontAsk",
      noTools: true,
      idleTimeoutMs: 10_000,
      logPath: join(dir, "log"),
      signal,
    },
    {
      claude: fake,
      qwen: "qwen",
      codex: fake,
      codexHome: join(dir, "home"),
      pi: "pi",
      piHome: "pi-home",
    },
  );
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error, "Cancelled.");
  assert.ok(reads >= 2);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!existsSync(join(dir, "spawned")));
});
