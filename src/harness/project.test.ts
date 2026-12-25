import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { HarnessKind } from "../definition/load.ts";
import { runTurn } from "./claude.ts";

test("a run in the Meta Repository loads its instructions and skills with hooks off", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-project-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "main");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
  const fake = join(dir, "harness");
  await writeFile(
    fake,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"; cat > /dev/null\n`,
  );
  await chmod(fake, 0o755);
  await writeFile(join(dir, "system.md"), "Be brief.");
  mkdirSync(join(dir, "pi-home"));
  const args = async (harness: HarnessKind, project: boolean) => {
    await runTurn(
      {
        harness,
        model: "m",
        cwd,
        project,
        prompt: "do it",
        systemPromptFile: join(dir, "system.md"),
        permissionMode: "bypassPermissions",
        idleTimeoutMs: 10_000,
        logPath: join(dir, "log"),
      },
      {
        claude: fake,
        qwen: fake,
        codex: fake,
        codexHome: join(dir, "codex"),
        pi: fake,
        piHome: join(dir, "pi-home"),
      },
    );
    return readFileSync(join(dir, "args"), "utf8");
  };
  for (const harness of ["claude", "qwen"] as const) {
    assert.match(
      await args(harness, true),
      /^--settings\n\{"disableAllHooks":true\}$/m,
    );
    assert.doesNotMatch(await args(harness, false), /--settings/);
  }
  const codex = await args("codex", true);
  assert.match(codex, /^features\.hooks=false$/m);
  assert.match(codex, /^project_doc_fallback_filenames=\["CLAUDE\.md"\]$/m);
  // codex could not commit there otherwise.
  assert.match(codex, /writable_roots=\[".*\/main\/\.git"\]/);
  assert.doesNotMatch(await args("codex", false), /hooks|writable_roots/);
  const pi = await args("pi", true);
  assert.match(pi, /^--skill\n.*\/main\/\.agents\/skills$/m);
  assert.doesNotMatch(pi, /\.claude\/skills/);
  assert.doesNotMatch(await args("pi", false), /^--skill$/m);
});
