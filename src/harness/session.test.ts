import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  mkdir,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runTurn } from "./claude.ts";

// Each fake reports its session, then a second one, which must not fire again.
const FAKES = {
  claude: [
    '{"type":"system","subtype":"init","session_id":"s-claude"}',
    '{"type":"system","subtype":"init","session_id":"s-other"}',
    '{"type":"result","subtype":"success","result":"done","session_id":"s-claude","total_cost_usd":0}',
  ],
  codex: [
    '{"type":"thread.started","thread_id":"s-codex"}',
    '{"type":"thread.started","thread_id":"s-other"}',
    '{"type":"turn.completed","usage":{"input_tokens":1}}',
  ],
} as const;

for (const [harness, lines] of Object.entries(FAKES)) {
  test(`${harness} turns report their session once, before the turn ends`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), `nakara-session-${harness}-`));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const fake = join(dir, harness);
    await writeFile(
      fake,
      `#!/bin/sh\ncat > /dev/null\n${lines.map((l) => `echo '${l}'`).join("\n")}\n`,
    );
    await chmod(fake, 0o755);
    await writeFile(join(dir, "system.md"), "");
    const sessions: string[] = [];
    let ended = false;
    const outcome = await runTurn(
      {
        harness: harness as "claude" | "codex",
        model: undefined,
        cwd: dir,
        prompt: "do it",
        systemPromptFile: join(dir, "system.md"),
        permissionMode: "bypassPermissions",
        idleTimeoutMs: 10_000,
        logPath: join(dir, "log"),
        onSession: (id) => {
          assert.equal(ended, false);
          sessions.push(id);
        },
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
    ended = true;
    assert.equal(outcome.ok, true);
    assert.deepEqual(sessions, [`s-${harness}`]);
  });
}

test("a turn with a gh guard runs with the guard's gh first on its PATH", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-session-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = join(dir, "claude");
  // The harness reports which gh it would run.
  await writeFile(
    fake,
    `#!/bin/sh\ncat > /dev/null\necho "{\\"type\\":\\"result\\",\\"subtype\\":\\"success\\",\\"result\\":\\"$(command -v gh)\\",\\"session_id\\":\\"s\\",\\"total_cost_usd\\":0}"\n`,
  );
  await chmod(fake, 0o755);
  await writeFile(join(dir, "system.md"), "");
  const guard = join(dir, "run-1.gh");
  const outcome = await runTurn(
    {
      harness: "claude",
      model: undefined,
      cwd: dir,
      prompt: "do it",
      systemPromptFile: join(dir, "system.md"),
      permissionMode: "bypassPermissions",
      idleTimeoutMs: 10_000,
      logPath: join(dir, "log"),
      ghGuard: guard,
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
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result, join(guard, "gh"));
});

test("in a container the gh guard is mounted read-only and put first on the image's PATH", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-session-guard-docker-"));
  const oldPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = oldPath;
    await rm(dir, { recursive: true, force: true });
  });
  const argsFile = join(dir, "docker-args.json");
  const docker = join(dir, "docker");
  await writeFile(
    docker,
    `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] === "run") fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume();
process.stdin.on("end", () => console.log('{"type":"result","subtype":"success","result":"ok","session_id":"s","total_cost_usd":0}'));
`,
  );
  await chmod(docker, 0o755);
  process.env.PATH = `${dir}:${oldPath}`;
  const fake = join(dir, "claude");
  await writeFile(fake, "#!/bin/sh\n");
  await chmod(fake, 0o755);
  await writeFile(join(dir, "system.md"), "");
  const guard = join(dir, "run-1.gh");
  const outcome = await runTurn(
    {
      harness: "claude",
      model: undefined,
      cwd: dir,
      prompt: "do it",
      systemPromptFile: join(dir, "system.md"),
      permissionMode: "bypassPermissions",
      idleTimeoutMs: 10_000,
      logPath: join(dir, "log"),
      ghGuard: guard,
      docker: { image: "nakara-agent", mounts: [], home: join(dir, "home") },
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
  assert.equal(outcome.ok, true);
  const args = JSON.parse(await readFile(argsFile, "utf8")) as string[];
  assert.ok(args.includes(`${guard}:${guard}:ro`));
  const inner = args.slice(args.indexOf("nakara-agent") + 1);
  assert.deepEqual(inner.slice(0, 5), [
    "/bin/sh",
    "-c",
    'PATH="$0:$PATH" exec "$@"',
    guard,
    "claude",
  ]);
  // The wrapper keeps the image's PATH after the guard.
  const which = spawnSync(
    inner[0] ?? "",
    [...inner.slice(1, 4), "sh", "-c", 'command -v gh; echo "$PATH"'],
    { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } },
  );
  assert.deepEqual(which.stdout.trim().split("\n"), [
    join(guard, "gh"),
    `${guard}:/usr/bin:/bin`,
  ]);
  // In the container the guard runs with the image's node.
  assert.match(await readFile(join(guard, "gh"), "utf8"), /exec "node" /);
});

test("a container runs its own codex, and one for macOS is refused before it starts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-session-codex-docker-"));
  const oldPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = oldPath;
    await rm(dir, { recursive: true, force: true });
  });
  const argsFile = join(dir, "docker-args.json");
  await writeFile(
    join(dir, "docker"),
    `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] === "run") fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume();
`,
  );
  await chmod(join(dir, "docker"), 0o755);
  process.env.PATH = `${dir}:${oldPath}`;
  const mac = Buffer.from("cffaedfe0c000001", "hex");
  const linux = join(await realpath(dir), "codex-linux");
  await mkdir(join(linux, "bin"), { recursive: true });
  await writeFile(join(linux, "bin/codex"), "ELF");
  await writeFile(join(dir, "codex"), mac);
  await writeFile(join(dir, "claude"), "#!/bin/sh\n");
  await writeFile(join(dir, "system.md"), "");
  await mkdir(join(dir, "login"));
  const start = (containerCodex?: string) =>
    runTurn(
      {
        harness: "codex",
        model: undefined,
        cwd: dir,
        prompt: "review it",
        systemPromptFile: join(dir, "system.md"),
        permissionMode: "bypassPermissions",
        idleTimeoutMs: 10_000,
        logPath: join(dir, "log"),
        docker: { image: "nakara-agent", mounts: [], home: join(dir, "home") },
      },
      {
        claude: join(dir, "claude"),
        qwen: "qwen",
        codex: join(dir, "codex"),
        containerCodex,
        codexHome: join(dir, "login"),
        pi: "pi",
        piHome: "pi-home",
      },
    );
  await assert.rejects(start(), /codex for macOS.*NAKARA_CONTAINER_CODEX_BIN/);
  assert.ok(!existsSync(argsFile));
  await start(join(linux, "bin/codex"));
  const args = JSON.parse(await readFile(argsFile, "utf8")) as string[];
  // Its helper programs sit beside its bin folder.
  assert.ok(args.includes(`${linux}:${linux}:ro`));
  assert.equal(
    args[args.indexOf("nakara-agent") + 1],
    join(linux, "bin/codex"),
  );
});

test("a resumed claude session's cost and budget leave out what the session had cost before", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-session-cost-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = join(dir, "claude");
  await writeFile(
    fake,
    `#!/bin/sh\ncat > /dev/null\necho "$@" > ${dir}/args\necho '{"type":"result","subtype":"success","result":"done","session_id":"s","total_cost_usd":4.5}'\n`,
  );
  await chmod(fake, 0o755);
  await writeFile(join(dir, "system.md"), "");
  const turn = async (over: {
    resumeSession?: string;
    sessionSpentUsd?: number;
  }) => {
    const totals: number[] = [];
    const outcome = await runTurn(
      {
        harness: "claude",
        model: undefined,
        cwd: dir,
        prompt: "go on",
        systemPromptFile: join(dir, "system.md"),
        permissionMode: "bypassPermissions",
        idleTimeoutMs: 10_000,
        logPath: join(dir, "log"),
        maxBudgetUsd: 2,
        onSessionCost: (usd) => totals.push(usd),
        ...over,
      },
      {
        claude: fake,
        qwen: "qwen",
        codex: "codex",
        codexHome: join(dir, "home"),
        pi: "pi",
        piHome: "pi-home",
      },
    );
    assert.deepEqual(totals, [4.5]);
    const cap = /--max-budget-usd (\S+)/.exec(
      await readFile(join(dir, "args"), "utf8"),
    )?.[1];
    return [outcome.costUsd, cap];
  };
  assert.deepEqual(await turn({ resumeSession: "s", sessionSpentUsd: 4 }), [
    0.5,
    "6.00",
  ]);
  // A new session, and a session whose total started again at zero.
  assert.deepEqual(await turn({ sessionSpentUsd: 4 }), [4.5, "2.00"]);
  assert.deepEqual(await turn({ resumeSession: "s", sessionSpentUsd: 9 }), [
    4.5,
    "11.00",
  ]);
});
