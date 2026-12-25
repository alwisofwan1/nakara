import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadConfig } from "./config.ts";

test("under node --test the default data dir is not the real installation's", () => {
  // Starting a factory sweeps the containers labelled with this dir.
  assert.ok(!loadConfig({}).dataDir.startsWith(homedir()));
  assert.equal(loadConfig({ NAKARA_DATA_DIR: "/x" }).dataDir, "/x");
});

test("pi's binary is its own launcher in NAKARA_PI_HOME when there is one, else pi on PATH", (t) => {
  const home = mkdtempSync(join(tmpdir(), "nakara-pi-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(loadConfig({ NAKARA_PI_HOME: home }).piBin, "pi");
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin/pi"), "#!/bin/sh\n");
  assert.equal(
    loadConfig({ NAKARA_PI_HOME: home }).piBin,
    join(home, "bin/pi"),
  );
  assert.equal(
    loadConfig({ NAKARA_PI_HOME: home, NAKARA_PI_BIN: "/opt/pi" }).piBin,
    "/opt/pi",
  );
});

test("containers get the Linux claude and codex in the data dir when there are any, else the host's", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nakara-data-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bins = (env = {}) => {
    const c = loadConfig({
      NAKARA_DATA_DIR: dir,
      NAKARA_CLAUDE_BIN: "/opt/claude",
      NAKARA_CODEX_BIN: "/opt/codex",
      ...env,
    });
    return [c.containerClaudeBin, c.containerCodexBin];
  };
  assert.deepEqual(bins(), ["/opt/claude", "/opt/codex"]);
  const claude = join(dir, "bin/claude-linux");
  const codex = join(dir, "bin/codex-linux/bin/codex");
  mkdirSync(join(dir, "bin/codex-linux/bin"), { recursive: true });
  writeFileSync(claude, "");
  writeFileSync(codex, "");
  assert.deepEqual(bins(), [claude, codex]);
  assert.deepEqual(
    bins({
      NAKARA_CONTAINER_CLAUDE_BIN: "/opt/x",
      NAKARA_CONTAINER_CODEX_BIN: "/opt/y",
    }),
    ["/opt/x", "/opt/y"],
  );
});
