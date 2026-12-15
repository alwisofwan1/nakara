import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTurn } from "./claude.ts";

const answer = (
  cost: number,
  text: string,
  stop = "stop",
  error = "",
  provider = "anthropic",
) =>
  JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      provider,
      stopReason: stop,
      ...(error && { errorMessage: error }),
      usage: { cost: { total: cost } },
      content: text ? [{ type: "text", text }] : [],
    },
  });

/** A fake pi: records its arguments, rules and agent directory, then prints `events`. */
async function fakePi(dir: string, events: string[]): Promise<string> {
  const fake = join(dir, "pi");
  await writeFile(join(dir, "events"), `${events.join("\n")}\n`);
  await writeFile(
    fake,
    `#!/bin/sh
printf '%s\\n' "$@" > "${dir}/args"; cat > "${dir}/stdin"
printf '%s' "$NAKARA_PI_RULES" > "${dir}/rules"
while [ $# -gt 0 ]; do
  case "$1" in
    --agent-dir) home="$2"; shift ;;
    --session-dir) sessions="$2"; shift ;;
  esac
  shift
done
echo "$home" > "${dir}/home"
ls -A "$home" > "${dir}/home-files"; ls -A "$sessions" > "${dir}/sessions-seen"
cp "$home/mcp.json" "${dir}/mcp.json" 2>/dev/null
readlink "$home/auth.json" > "${dir}/auth-link"
echo '{"session":"s-1"}' > "$sessions/s-1.jsonl"
cat "${dir}/events"
`,
  );
  await chmod(fake, 0o755);
  return fake;
}

async function setup(events: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "nakara-pi-"));
  const piHome = join(dir, "operator");
  await mkdir(piHome);
  await writeFile(join(piHome, "auth.json"), "{}");
  await writeFile(
    join(piHome, "settings.json"),
    JSON.stringify({ defaultModel: "m", theme: "dark", packages: ["x"] }),
  );
  await writeFile(join(dir, "system.md"), "Be brief.");
  const bins = {
    claude: "claude",
    qwen: "qwen",
    codex: "codex",
    codexHome: join(dir, "codex"),
    pi: await fakePi(dir, events),
    piHome,
  };
  const base = {
    harness: "pi" as const,
    model: "anthropic/claude-sonnet-5-5",
    effort: "high",
    cwd: dir,
    prompt: "do it",
    systemPromptFile: join(dir, "system.md"),
    permissionMode: "bypassPermissions" as const,
    disallowedTools: ["Bash(gh pr merge:*)"],
    idleTimeoutMs: 10_000,
    logPath: join(dir, "log"),
    piSessions: join(dir, "pi-sessions"),
  };
  return { dir, bins, base };
}

test("pi turns: args, own agent directory, session, cost and tools", async () => {
  const { dir, bins, base } = await setup([
    '{"type":"session","version":3,"id":"s-1","cwd":"/x"}',
    '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"open"}}',
    '{"type":"tool_execution_start","toolCallId":"c1","toolName":"mcp__gh__search","args":{}}',
    answer(0.25, ""),
    answer(0.5, "opened PR"),
    '{"type":"agent_end","messages":[],"willRetry":false}',
  ]);
  const text: string[] = [];
  const tools: string[] = [];
  const sessions: string[] = [];
  const out = await runTurn(
    {
      ...base,
      mcpConfig: { gh: { command: "gh-mcp", args: [] } },
      mcpConfigPath: join(dir, "mcp-unused.json"),
      onText: (t) => text.push(t),
      onTool: (t) => tools.push(t),
      onSession: (s) => sessions.push(s),
    },
    bins,
  );
  assert.deepEqual(
    [out.ok, out.sessionId, out.result, out.costUsd, out.numTurns, out.error],
    [true, "s-1", "opened PR", 0.75, 2, null],
  );
  assert.deepEqual(
    [text, tools, sessions],
    [["open"], ["mcp__gh__search"], ["s-1"]],
  );

  const args = (await readFile(join(dir, "args"), "utf8")).split("\n");
  for (const flag of ["-p", "--no-extensions", "--no-skills", "--no-approve"])
    assert.ok(args.includes(flag), flag);
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(after("--mode"), "json");
  assert.equal(after("--model"), "anthropic/claude-sonnet-5-5");
  assert.equal(after("--thinking"), "high");
  assert.equal(after("--append-system-prompt"), base.systemPromptFile);
  assert.match(after("-e") ?? "", /pi-guard\.ts$/);
  assert.equal(args.includes("--session"), false);
  // Its MCP servers need pi's built-in MCP back, which --no-extensions turns off.
  assert.ok(args.includes("builtin:mcp"));
  assert.equal(args.includes("--no-mcp"), false);
  assert.equal(await readFile(join(dir, "stdin"), "utf8"), "do it");
  assert.deepEqual(JSON.parse(await readFile(join(dir, "rules"), "utf8")), {
    disallowed: ["Bash(gh pr merge:*)"],
  });

  // The run's own directory: the login linked, only the default model kept, MCP tools direct.
  const home = (await readFile(join(dir, "home"), "utf8")).trim();
  assert.ok(home.startsWith(`${bins.piHome}.runs/`));
  assert.equal(existsSync(home), false);
  assert.equal(
    (await readFile(join(dir, "auth-link"), "utf8")).trim(),
    join(bins.piHome, "auth.json"),
  );
  assert.deepEqual(JSON.parse(await readFile(join(dir, "mcp.json"), "utf8")), {
    mcpServers: { gh: { command: "gh-mcp", args: [], exposure: "direct" } },
  });
  assert.deepEqual(await readdir(base.piSessions), ["s-1.jsonl"]);

  // A follow-up resumes its session from the item's kept sessions.
  await runTurn({ ...base, resumeSession: "s-1" }, bins);
  const again = (await readFile(join(dir, "args"), "utf8")).split("\n");
  assert.equal(again[again.indexOf("--session") + 1], "s-1");
  assert.equal(
    (await readFile(join(dir, "sessions-seen"), "utf8")).trim(),
    "s-1.jsonl",
  );
});

test("an allowlisted pi run gets its allowlist as rules", async () => {
  const { dir, bins, base } = await setup([
    answer(0, "done"),
    '{"type":"agent_end","messages":[]}',
  ]);
  await runTurn(
    { ...base, permissionMode: "dontAsk", allowedTools: ["mcp__nakara"] },
    bins,
  );
  assert.deepEqual(JSON.parse(await readFile(join(dir, "rules"), "utf8")), {
    allowed: ["mcp__nakara"],
    disallowed: ["Bash(gh pr merge:*)"],
  });
  const args = (await readFile(join(dir, "args"), "utf8")).split("\n");
  assert.ok(args.includes("--no-mcp"));
  assert.equal(args.includes("builtin:mcp"), false);
});

test("a pi run that fails on its provider reports the error, and a limit as one", async () => {
  const failing = await setup([
    answer(0.1, "", "error", "500 internal error"),
    '{"type":"agent_end","messages":[],"willRetry":false}',
  ]);
  const out = await runTurn(failing.base, failing.bins);
  assert.deepEqual(
    [out.ok, out.error, out.costUsd, out.limit],
    [false, "500 internal error", 0.1, null],
  );

  const limited = await setup([
    answer(
      0,
      "",
      "error",
      '429 {"type":"error","error":{"type":"rate_limit_error"}}',
    ),
    '{"type":"agent_end","messages":[],"willRetry":true}',
    answer(
      0,
      "",
      "error",
      '429 {"type":"error","error":{"type":"rate_limit_error"}}',
    ),
    '{"type":"agent_end","messages":[],"willRetry":false}',
  ]);
  const hit = await runTurn(limited.base, limited.bins);
  assert.equal(hit.ok, false);
  assert.equal(hit.limit?.worked, false);
  assert.match(hit.error ?? "", /^pi hit a rate or usage limit: 429/);
});

test("a pi run is stopped once its cost reaches the budget left", async () => {
  const { bins, base } = await setup([
    answer(0.6, "step one"),
    answer(0.6, "step two"),
    // Never reached: the run is stopped after the second answer.
    '{"type":"agent_end","messages":[]}',
  ]);
  const out = await runTurn({ ...base, maxBudgetUsd: 1 }, bins);
  assert.equal(out.ok, false);
  assert.match(
    out.error ?? "",
    /reached its budget \(\$1\.20 of the \$1\.00 left\)/,
  );
  assert.equal(out.costUsd, 1.2);
});

test("a pi run on a ChatGPT plan (openai-codex) records $0 and is never stopped by the budget", async () => {
  const { bins, base } = await setup([
    answer(0.6, "step one", "stop", "", "openai-codex"),
    answer(0.6, "step two", "stop", "", "openai-codex"),
    '{"type":"agent_end","messages":[]}',
  ]);
  const out = await runTurn(
    { ...base, model: "openai-codex/gpt-6.2-sol", maxBudgetUsd: 1 },
    bins,
  );
  assert.deepEqual(
    [out.ok, out.costUsd, out.numTurns, out.result],
    [true, 0, 2, "step two"],
  );
});
