// Runs one turn of a coding agent headless and reports the outcome.
// claude: Claude Code (`claude -p`). qwen: the same CLI behind
// NAKARA_QWEN_BIN (a wrapper that pins the gateway and model).
// codex: `codex exec --json`, logged in under its own CODEX_HOME.
// pi: `pi -p --mode json` in an agent directory of its own (pi-home.ts), held
// to the run's tool rules by the guard extension (pi-guard.ts).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import type { HarnessKind } from "../definition/load.ts";
import {
  dockerize,
  linuxProgram,
  nativeCodex,
  removeContainer,
  type DockerSpec,
} from "../runner/docker.ts";
import { hostEnv } from "../runner/env.ts";
import { writeGhGuard } from "../runner/gh-guard.ts";
import { openCodexHome } from "./codex-home.ts";
import { openPiHome, PI_GUARD, piEntry, type PiHome } from "./pi-home.ts";
import { EgressWatch } from "./egress-watch.ts";
import { LIMIT_HIT, LimitWatch, type RateLimit } from "./limits.ts";
import { StreamCost } from "./pricing.ts";
import { assertPlainDir } from "../runner/plain-dir.ts";
import { openInternal, writeInternal } from "../runner/workspace.ts";

/** How long a stopped harness gets to exit on SIGTERM before it is killed. */
export const KILL_GRACE_MS = 5_000;

export interface TurnRequest {
  harness: HarnessKind;
  model: string | undefined;
  /** The CLI's effort (reasoning) level; undefined keeps its default. */
  effort?: string | undefined;
  cwd: string;
  /**
   * `cwd` is the Meta Repository's clone: its instructions and skills load,
   * and none of its hooks run.
   */
  project?: boolean | undefined;
  prompt: string;
  systemPromptFile: string;
  /** Continue an existing conversation (follow-ups keep their context). */
  resumeSession?: string | undefined;
  /**
   * What claude last reported as the resumed session's total. Its result and
   * its --max-budget-usd count the whole session, not this run.
   */
  sessionSpentUsd?: number | undefined;
  /** The session's new total, when claude reports one: the next run's `sessionSpentUsd`. */
  onSessionCost?: ((usd: number) => void) | undefined;
  /** Where the item's codex sessions are kept between its runs, outside every agent mount. */
  codexSessions?: string | undefined;
  /** Where the item's pi sessions are kept between its runs, outside every agent mount. */
  piSessions?: string | undefined;
  mcpConfig?: Record<string, unknown> | undefined;
  mcpConfigPath?: string | undefined;
  allowedTools?: string[] | undefined;
  disallowedTools?: string[] | undefined;
  /**
   * Run with no tool at all, built-in ones included, whatever settings or
   * approvals the CLI would inherit: claude gets `--tools ""`. Nakara does
   * this only for claude so far; any other harness refuses the run before it
   * starts (pi's `--no-tools` could be wired up later).
   */
  noTools?: boolean | undefined;
  /**
   * The only built-in tools claude and qwen offer the model. `allowedTools`
   * alone is not enough: dontAsk still runs Bash commands that only read.
   */
  tools?: string[] | undefined;
  /** "bypassPermissions" for agents working in a workspace, "dontAsk" for the allowlisted foreman. */
  permissionMode: "bypassPermissions" | "dontAsk";
  maxBudgetUsd?: number | undefined;
  idleTimeoutMs: number;
  logPath: string;
  env?: NodeJS.ProcessEnv | undefined;
  /** Run inside a container instead of on the host; `env` then holds everything it gets. */
  docker?: DockerSpec | undefined;
  /**
   * An internal directory for the gh guard (runner/gh-guard.ts): written there
   * and put first on the harness's PATH, so its gh refuses a body that starts
   * with /nakara.
   */
  ghGuard?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Called once when the harness reports its session, before the turn ends. */
  onSession?: ((sessionId: string) => void) | undefined;
  /** Called for each external MCP tool call (mcp__<server>__<tool>); never for Nakara's own. */
  onTool?: ((tool: string) => void) | undefined;
  /** Called once for every tool call, Nakara's own and built-in ones too (Bash, Read, …). */
  onToolUse?: ((tool: string) => void) | undefined;
  /** Called when a tool call fails, with the tool's name (claude and pi; #243). */
  onToolError?: ((tool: string) => void) | undefined;
  /**
   * Called with each piece of the answer's text as it is written (claude and
   * pi): claude is asked for partial messages; neither's stay in the log.
   */
  onText?: ((delta: string) => void) | undefined;
}

export interface TurnOutcome {
  ok: boolean;
  sessionId: string | null;
  result: string | null;
  error: string | null;
  /** The run failed because the harness hit a rate or usage limit (see limits.ts). */
  limit?: RateLimit | null;
  costUsd: number;
  numTurns: number | null;
  durationMs: number;
  /** The tools the CLI refused to run, by name, as its result reports them (claude only). */
  denied?: string[] | undefined;
}

export interface Binaries {
  claude: string;
  /** The claude mounted into containers; unset, the host's own. */
  containerClaude?: string | undefined;
  qwen: string;
  codex: string;
  /** The codex containers run; unset, the host's own. */
  containerCodex?: string | undefined;
  /** The operator's CODEX_HOME for factory runs, apart from ~/.codex; each run gets a copy of its login. */
  codexHome: string;
  pi: string;
  /** The pi agent directory whose login and models factory runs use (pi-home.ts). */
  piHome: string;
}

/** What the session a run resumes had cost before it; 0 for a new session. */
const sessionSpent = (req: TurnRequest): number =>
  req.resumeSession ? (req.sessionSpentUsd ?? 0) : 0;

interface Command {
  bin: string;
  args: string[];
  env: Record<string, string>;
  /** What a container runs, when not `bin` itself. */
  inner?: string[] | undefined;
  /** Host paths a container mounts read-write, and read-only, for this harness. */
  mounts?: string[] | undefined;
  readOnly?: string[] | undefined;
}

async function claudeCommand(
  req: TurnRequest,
  bins: Binaries,
): Promise<Command> {
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--append-system-prompt-file",
    req.systemPromptFile,
  ];
  if (req.harness === "claude" && req.model) args.push("--model", req.model);
  if (req.harness === "claude" && req.effort) args.push("--effort", req.effort);
  if (req.resumeSession) args.push("--resume", req.resumeSession);
  // Wins over the project's own settings; its CLAUDE.md and skills still load.
  if (req.project) args.push("--settings", '{"disableAllHooks":true}');
  if (req.harness === "claude" && req.onText)
    args.push("--include-partial-messages");
  if (req.mcpConfig && req.mcpConfigPath) {
    await writeInternal(
      req.mcpConfigPath,
      JSON.stringify({ mcpServers: req.mcpConfig }, null, 2),
      0o600,
    );
    args.push("--mcp-config", req.mcpConfigPath);
  }
  // Never inherit the operator's personal MCP servers into factory runs.
  args.push("--strict-mcp-config", "--permission-mode", req.permissionMode);
  if (req.noTools) args.push("--tools", "");
  else if (req.tools) args.push("--tools", req.tools.join(","));
  if (req.allowedTools?.length)
    args.push("--allowedTools", ...req.allowedTools);
  if (req.disallowedTools?.length)
    args.push("--disallowedTools", ...req.disallowedTools);
  if (req.maxBudgetUsd !== undefined && req.harness === "claude")
    args.push(
      "--max-budget-usd",
      (sessionSpent(req) + Math.max(req.maxBudgetUsd, 0.01)).toFixed(2),
    );
  return {
    bin: req.harness === "qwen" ? bins.qwen : bins.claude,
    args,
    env: {},
  };
}

async function codexCommand(
  req: TurnRequest,
  bins: Binaries,
): Promise<Command> {
  const instructions = await readFile(req.systemPromptFile, "utf8");
  // A JSON string is a valid TOML basic string, which is how -c parses values.
  const args = [
    "exec",
    ...(req.resumeSession ? ["resume"] : []),
    "--json",
    "--skip-git-repo-check",
  ];
  args.push("-c", `developer_instructions=${JSON.stringify(instructions)}`);
  if (req.model) args.push("-m", req.model);
  if (req.effort)
    args.push("-c", `model_reasoning_effort=${JSON.stringify(req.effort)}`);
  if (req.project)
    args.push(
      "-c",
      "features.hooks=false",
      "-c",
      'project_doc_fallback_filenames=["CLAUDE.md"]',
      // codex cuts longer instructions, by default at 32 KiB.
      "-c",
      "project_doc_max_bytes=262144",
    );
  if (req.docker)
    args.push("--dangerously-bypass-approvals-and-sandbox"); // the container is the sandbox
  else
    args.push(
      "-c",
      'sandbox_mode="workspace-write"',
      "-c",
      "sandbox_workspace_write.network_access=true",
      // codex keeps the .git of the folder it starts in read-only, so the
      // agent could not commit there.
      ...(req.project
        ? [
            "-c",
            `sandbox_workspace_write.writable_roots=${JSON.stringify([await realpath(join(req.cwd, ".git"))])}`,
          ]
        : []),
    );
  if (req.resumeSession) args.push(req.resumeSession);
  args.push("-");
  return {
    bin: req.docker
      ? linuxProgram(nativeCodex(bins.containerCodex ?? bins.codex), "codex")
      : nativeCodex(bins.codex),
    args,
    env: { CODEX_HOME: bins.codexHome },
  };
}

/** Where a project keeps its skills, for a harness that must be told. */
const PROJECT_SKILLS = [".agents/skills", ".claude/skills", ".pi/skills"];

async function piCommand(
  req: TurnRequest,
  bins: Binaries,
  home: PiHome,
): Promise<Command> {
  const args = [
    "-p",
    "--mode",
    "json",
    "--agent-dir",
    home.path,
    "--session-dir",
    home.sessions,
    "--append-system-prompt",
    req.systemPromptFile,
    // Only Nakara's guard: never the operator's extensions, skills or prompts,
    // nor a repository's own .pi files.
    "--no-extensions",
    "-e",
    PI_GUARD,
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-approve",
    "--offline",
  ];
  // --no-skills still takes the ones named here.
  if (req.project)
    for (const dir of PROJECT_SKILLS)
      if (
        await assertPlainDir(req.cwd, join(req.cwd, dir)).then(
          () => true,
          () => false,
        )
      )
        args.push("--skill", join(req.cwd, dir));
  // --no-extensions turns off pi's built-in MCP support too; the run's servers need it back.
  if (req.mcpConfig && Object.keys(req.mcpConfig).length)
    args.push("-e", "builtin:mcp");
  else args.push("--no-mcp");
  if (req.model) args.push("--model", req.model);
  if (req.effort) args.push("--thinking", req.effort);
  if (req.resumeSession) args.push("--session", req.resumeSession);
  const env = {
    NAKARA_PI_RULES: JSON.stringify({
      // dontAsk runs only what is allowed; bypassPermissions all but the disallowed.
      allowed:
        req.permissionMode === "dontAsk" ? (req.allowedTools ?? []) : undefined,
      disallowed: req.disallowedTools ?? [],
    }),
  };
  if (!req.docker) return { bin: bins.pi, args, env };
  const entry = await piEntry(bins.pi);
  return {
    bin: bins.pi,
    args,
    env,
    inner: ["node", entry.cli, ...args],
    mounts: [home.path],
    readOnly: [entry.modules, PI_GUARD],
  };
}

export async function runTurn(
  req: TurnRequest,
  bins: Binaries,
): Promise<TurnOutcome> {
  // Nakara starts only claude with every tool off so far.
  if (req.noTools && req.harness !== "claude")
    return failed(
      `Nakara does not start the ${req.harness} harness with no tools yet.`,
      0,
    );
  if (req.harness === "pi") {
    if (req.signal?.aborted) return failed("Cancelled.", 0);
    let home: PiHome;
    try {
      home = await openPiHome({
        operatorHome: bins.piHome,
        piBin: bins.pi,
        sessions: req.piSessions,
        mcpServers: req.mcpConfig,
        model: req.model,
        docker: req.docker !== undefined,
      });
    } catch (error) {
      return failed((error as Error).message, 0);
    }
    try {
      return await turn(req, bins, await piCommand(req, bins, home));
    } catch (error) {
      return failed((error as Error).message, 0);
    } finally {
      await home.close();
    }
  }
  if (req.harness !== "codex") return turn(req, bins);
  const home = await openCodexHome(
    bins.codexHome,
    req.codexSessions,
    req.resumeSession,
  );
  try {
    // The login link points outside the home; a container sees it at the same path.
    const docker = req.docker && {
      ...req.docker,
      mounts: [...req.docker.mounts, ...(home.login ? [home.login] : [])],
    };
    return await turn({ ...req, docker }, { ...bins, codexHome: home.path });
  } finally {
    await home.close();
  }
}

async function turn(
  req: TurnRequest,
  bins: Binaries,
  piCmd?: Command,
): Promise<TurnOutcome> {
  const codex = req.harness === "codex";
  const pi = req.harness === "pi";
  const cmd =
    piCmd ??
    (codex ? await codexCommand(req, bins) : await claudeCommand(req, bins));
  const { bin, args, env } = cmd;

  const started = Date.now();
  // Stopped before it started: never spawn, so no container can outlive the stop.
  if (req.signal?.aborted) return failed("Cancelled.", 0);
  const log = (await openInternal(req.logPath)).createWriteStream();
  const container = req.docker ? `nakara-${randomUUID()}` : undefined;
  const guard = req.ghGuard;
  if (guard) await writeGhGuard(guard, req.docker ? "node" : process.execPath);
  const inner = cmd.inner ?? [
    req.harness === "claude" ? "claude" : bin,
    ...args,
  ];
  const host = { ...hostEnv(req.harness), ...req.env, ...env };
  const command = req.docker
    ? dockerize(
        {
          ...req.docker,
          name: container,
          mounts: [
            ...req.docker.mounts,
            ...(codex ? [bins.codexHome] : []),
            ...(cmd.mounts ?? []),
          ],
          // qwen's wrapper and codex's vendor directory (helper binaries sit beside codex) keep their host paths.
          // The run's own prompt and MCP config are the only internal files it sees, read-only.
          readOnly: [
            ...(req.docker.readOnly ?? []),
            ...(guard ? [guard] : []),
            ...(codex ? [] : [req.systemPromptFile]),
            ...(!codex && !pi && req.mcpConfig && req.mcpConfigPath
              ? [req.mcpConfigPath]
              : []),
            ...(cmd.readOnly ?? []),
            ...(req.harness === "qwen"
              ? [bin]
              : codex
                ? [dirname(dirname(bin))]
                : []),
          ],
        },
        bins.containerClaude ?? bins.claude,
        req.cwd,
        // The image's own PATH, with the guard first.
        guard
          ? ["/bin/sh", "-c", 'PATH="$0:$PATH" exec "$@"', guard, ...inner]
          : inner,
        { ...req.env, ...env } as Record<string, string>,
      )
    : {
        cmd: bin,
        args,
        env: guard ? { ...host, PATH: `${guard}:${host.PATH ?? ""}` } : host,
      };
  // A stop that came while the log and guard were written: still never spawn.
  // From here to the abort listener below nothing awaits, so none is missed.
  if (req.signal?.aborted) {
    log.end();
    return failed("Cancelled.", Date.now() - started);
  }
  const child = spawn(command.cmd, command.args, {
    cwd: req.cwd,
    env: command.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const signal = (name: NodeJS.Signals) => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, name);
      } catch {
        child.kill(name);
      }
    }
  };
  // Signals to the docker CLI do not reliably reach the container, so it is removed by name.
  let killed = false;
  let forceKill: NodeJS.Timeout | undefined;
  const kill = () => {
    if (killed) return;
    killed = true;
    if (container) void removeContainer(container);
    signal("SIGTERM");
    forceKill = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
  };

  let idle: NodeJS.Timeout | undefined;
  let idleFired = false;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      idleFired = true;
      kill();
    }, req.idleTimeoutMs);
  };
  touch();
  req.signal?.addEventListener("abort", kill, { once: true });
  // A model host the egress proxy refuses ends the run instead of retrying until the idle timeout.
  const egress = new EgressWatch(req.harness, req.docker?.egress?.allow, kill);
  const limits = new LimitWatch(Boolean(req.docker));

  let final: Record<string, unknown> | undefined;
  let lastAssistantText: string | null = null;
  let initSession: string | null = null;
  let stderrTail = "";
  /** The unfinished last line of stderr, so a refusal split across chunks is still seen. */
  let stderrLine = "";
  child.stderr.on("data", (chunk: Buffer) => {
    touch();
    stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    const lines = (stderrLine + chunk.toString()).split("\n");
    stderrLine = lines.pop() ?? "";
    for (const line of lines) egress.line(line);
    log.write(chunk);
  });
  // What the stream's usage cost, for a claude run that ends without its total.
  const streamed = new StreamCost();
  const seenTools = new Set<string>();
  const seenUses = new Set<string>();
  const useNames = new Map<string, string>();
  /** pi's run so far: its priced usage, its answers, and how its last one ended. */
  const piRun = {
    costUsd: 0,
    turns: 0,
    stop: null as string | null,
    error: null as string | null,
  };
  let overBudget = false;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    touch();
    const knownSession = initSession;
    if (pi && line.includes('"message_update"')) {
      // pi's piece of a message as it is written: never logged, like claude's partials.
      const text = piTextDelta(line);
      if (text) req.onText?.(text);
      return;
    }
    // A partial message: a piece of text or a tool starting, never logged.
    const partial = streamEvent(line);
    if (partial) {
      streamed.add(partial.event);
      if (partial.text) req.onText?.(partial.text);
      if (req.onToolUse)
        for (const t of toolUses(line, seenUses, useNames)) req.onToolUse(t);
      return;
    }
    log.write(`${line}\n`);
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (pi) {
        if (event.type === "session" && typeof event.id === "string")
          initSession ??= event.id;
        if (event.type === "message_end") {
          const message = event.message as PiMessage | undefined;
          if (message?.role === "assistant") {
            limits.pi(message);
            piRun.turns += 1;
            // A ChatGPT plan (openai-codex) is not billed per token: $0, as for codex.
            if (message.provider !== "openai-codex")
              piRun.costUsd += Number(message.usage?.cost?.total ?? 0) || 0;
            piRun.stop = message.stopReason ?? null;
            piRun.error = message.errorMessage ?? null;
            lastAssistantText = assistantText(event) ?? lastAssistantText;
            if (message.stopReason === "error")
              egress.line(message.errorMessage ?? "");
            else egress.progress();
            // pi has no budget cap of its own: past what is left, the run is stopped.
            if (
              req.maxBudgetUsd !== undefined &&
              piRun.costUsd >= req.maxBudgetUsd
            ) {
              overBudget = true;
              kill();
            }
          }
        }
        // agent_end with willRetry: pi retries a failed request itself.
        if (event.type === "agent_end" && event.willRetry !== true)
          final = event;
      } else if (codex) {
        limits.codex(event);
        if (
          event.type === "thread.started" &&
          typeof event.thread_id === "string"
        )
          initSession ??= event.thread_id;
        const item = event.item as { type?: string; text?: string } | undefined;
        if (event.type === "item.completed" && item?.type === "agent_message")
          lastAssistantText = item.text ?? lastAssistantText;
        if (event.type === "turn.completed" || event.type === "turn.failed")
          final = event;
        if (event.type === "error") egress.line(String(event.message ?? ""));
        else if (String(event.type).startsWith("item.")) egress.progress();
      } else {
        limits.claude(event);
        if (event.type === "result") final = event;
        if (event.type === "system" && typeof event.session_id === "string")
          initSession ??= event.session_id;
        if (event.type === "assistant") {
          lastAssistantText = assistantText(event) ?? lastAssistantText;
          streamed.add(event);
          egress.progress();
        }
        if (event.type === "system") egress.line(line);
      }
    } catch {
      // Non-JSON output (e.g. wrapper scripts) is kept in the log only.
    }
    if (!knownSession && initSession) req.onSession?.(initSession);
    if (req.onTool) for (const t of toolCalls(line, seenTools)) req.onTool(t);
    if (req.onToolUse)
      for (const t of toolUses(line, seenUses, useNames)) req.onToolUse(t);
    if (req.onToolError)
      for (const t of toolErrors(line, useNames)) req.onToolError(t);
  });

  // A harness that exits before reading its prompt breaks the pipe (EPIPE); the exit code reports it.
  child.stdin.on("error", () => {});
  child.stdin.end(req.prompt);
  const exitCode = await new Promise<number | null>((resolve) => {
    child.on("error", (e) => {
      stderrTail += String(e);
      resolve(null);
    });
    child.on("close", (code) => resolve(code));
  });
  clearTimeout(idle);
  clearTimeout(forceKill);
  egress.stop();
  // A container created while the CLI was being stopped is removed once it exits.
  if (killed && container) await removeContainer(container);
  await new Promise<void>((resolve) => log.end(resolve));
  const durationMs = Date.now() - started;

  if (!final || egress.blocked || overBudget) {
    const why = req.signal?.aborted
      ? "Cancelled."
      : egress.blocked
        ? egress.blocked
        : overBudget
          ? `The run reached its budget ($${piRun.costUsd.toFixed(2)} of the $${(req.maxBudgetUsd ?? 0).toFixed(2)} left) and was stopped.`
          : idleFired
            ? `No output for ${Math.round(req.idleTimeoutMs / 60000)} minutes; the run was stopped.`
            : `The harness exited (code ${exitCode}) without a result. ${stderrTail.trim().slice(-800)}`;
    // Usage streamed before the end was spent; qwen and codex bill nothing per token.
    const estimate = req.harness === "claude" && streamed.seen;
    // pi prices each answer itself, so its cost so far is known.
    const costUsd = pi ? piRun.costUsd : estimate ? streamed.usd : 0;
    const limit =
      req.signal?.aborted || egress.blocked || idleFired || overBudget
        ? null
        : limits.limit();
    return {
      ...failed(
        estimate
          ? `${(limit ? limitError(req.harness, limit) : why).trim()} Its cost ($${costUsd.toFixed(2)}) is estimated from the streamed token usage.`
          : limit
            ? limitError(req.harness, limit)
            : why,
        durationMs,
      ),
      result: lastAssistantText,
      sessionId: initSession,
      costUsd,
      limit,
      numTurns: pi ? piRun.turns : null,
    };
  }
  if (pi) {
    const failure =
      piRun.stop === "error" || piRun.stop === "aborted"
        ? piRun.error || `Run ended with ${piRun.stop}.`
        : null;
    const limit = failure ? limits.limit() : null;
    return {
      ok: !failure,
      sessionId: initSession,
      result: lastAssistantText,
      error: limit ? limitError(req.harness, limit) : failure,
      limit,
      costUsd: piRun.costUsd,
      numTurns: piRun.turns,
      durationMs,
    };
  }
  if (codex) {
    const failure =
      final.type === "turn.failed"
        ? ((final.error as { message?: string } | undefined)?.message ??
          "Turn failed.")
        : null;
    const limit = failure ? limits.limit() : null;
    // ponytail: cost is 0 because ChatGPT-plan usage is not billed per token; add pricing if API keys are used.
    return {
      ok: !failure,
      sessionId: initSession,
      result: lastAssistantText,
      error: limit ? limitError(req.harness, limit) : failure,
      limit,
      costUsd: 0,
      numTurns: null,
      durationMs,
    };
  }
  const isError = final.is_error === true || final.subtype !== "success";
  const total = req.harness === "qwen" ? 0 : Number(final.total_cost_usd ?? 0);
  if (req.harness === "claude" && total > 0) req.onSessionCost?.(total);
  const spent = sessionSpent(req);
  const limit = isError ? limits.limit() : null;
  return {
    ok: !isError,
    sessionId:
      typeof final.session_id === "string" ? final.session_id : initSession,
    result: typeof final.result === "string" ? final.result : lastAssistantText,
    error: limit
      ? limitError(req.harness, limit)
      : isError
        ? `Run ended with ${String(final.subtype)}.`
        : null,
    limit,
    // A total below what the session had cost started again at zero.
    costUsd: total >= spent ? total - spent : total,
    numTurns: typeof final.num_turns === "number" ? final.num_turns : null,
    durationMs,
    denied: deniedTools(final),
  };
}

/** An assistant message of pi's `--mode json` stream (message_end). */
interface PiMessage {
  role?: string;
  provider?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: { cost?: { total?: number } };
  content?: { type: string; text?: string }[];
}

/** The text a pi message_update line adds to the answer, if any. */
export function piTextDelta(line: string): string {
  try {
    const event = JSON.parse(line) as {
      assistantMessageEvent?: { type?: string; delta?: unknown };
    };
    const e = event.assistantMessageEvent;
    return e?.type === "text_delta" && typeof e.delta === "string"
      ? e.delta
      : "";
  } catch {
    return "";
  }
}

/** The tool names a claude result lists under permission_denials. */
function deniedTools(final: Record<string, unknown>): string[] {
  const denials = final.permission_denials;
  if (!Array.isArray(denials)) return [];
  return denials.flatMap((d) =>
    typeof d?.tool_name === "string" ? [d.tool_name as string] : [],
  );
}

/** The external MCP tools a stream line calls, each call once (`seen` holds call ids). */
export function toolCalls(line: string, seen: Set<string>): string[] {
  return toolUses(line, seen).filter(
    (name) => name.startsWith("mcp__") && !name.startsWith("mcp__nakara__"),
  );
}

/** A claude partial-message line (`stream_event`): its text delta, if any; undefined for any other line. */
export function streamEvent(
  line: string,
): { text: string; event: Record<string, unknown> } | undefined {
  // Cheap test first: most lines are not partial messages.
  if (!line.includes('"stream_event"')) return undefined;
  try {
    const event = JSON.parse(line) as {
      type?: string;
      event?: { type?: string; delta?: { type?: string; text?: unknown } };
    };
    if (event.type !== "stream_event") return undefined;
    const delta = event.event?.delta;
    return {
      event,
      text:
        event.event?.type === "content_block_delta" &&
        delta?.type === "text_delta" &&
        typeof delta.text === "string"
          ? delta.text
          : "",
    };
  } catch {
    return undefined;
  }
}

/** Every tool a stream line calls, each call once (`seen` holds call ids). */
export function toolUses(
  line: string,
  seen: Set<string>,
  /** Filled with each call's id and tool name, for toolErrors. */
  names?: Map<string, string>,
): string[] {
  let event: {
    type?: string;
    message?: { content?: { type?: string; id?: string; name?: string }[] };
    event?: {
      type?: string;
      content_block?: { type?: string; id?: string; name?: string };
    };
    item?: { id?: string; type?: string; server?: string; tool?: string };
    toolCallId?: string;
    toolName?: string;
  };
  try {
    event = JSON.parse(line);
  } catch {
    return [];
  }
  // codex reports a call as item.started and again as item.completed; claude,
  // streaming, as a block that starts and again in its assistant message; pi
  // as the execution that starts.
  const block = event.event?.content_block;
  const calls =
    event.type === "tool_execution_start"
      ? [{ id: event.toolCallId, name: event.toolName }]
      : event.type === "stream_event"
        ? event.event?.type === "content_block_start" &&
          block?.type === "tool_use"
          ? [{ id: block.id, name: block.name }]
          : []
        : event.type === "assistant"
          ? (event.message?.content ?? [])
              .filter((c) => c.type === "tool_use")
              .map((c) => ({ id: c.id, name: c.name }))
          : event.item?.type === "mcp_tool_call"
            ? [
                {
                  id: event.item.id,
                  name: `mcp__${event.item.server}__${event.item.tool}`,
                },
              ]
            : [];
  return calls.flatMap(({ id, name }) => {
    if (!name) return [];
    if (id) {
      if (seen.has(id)) return [];
      seen.add(id);
      names?.set(id, name);
    }
    return [name];
  });
}

/**
 * The tools whose calls a stream line reports as failed (#243): claude's
 * tool_result with is_error, pi's tool_execution_end with isError. `names`
 * maps call ids to tools, as toolUses filled it.
 */
export function toolErrors(
  line: string,
  names: ReadonlyMap<string, string>,
): string[] {
  if (!line.includes("is_error") && !line.includes("isError")) return [];
  let event: {
    type?: string;
    message?: {
      content?: { type?: string; tool_use_id?: string; is_error?: boolean }[];
    };
    toolCallId?: string;
    isError?: boolean;
  };
  try {
    event = JSON.parse(line);
  } catch {
    return [];
  }
  const ids =
    event.type === "tool_execution_end"
      ? event.isError === true && event.toolCallId
        ? [event.toolCallId]
        : []
      : event.type === "user" && Array.isArray(event.message?.content)
        ? event.message.content
            .filter((c) => c.type === "tool_result" && c.is_error === true)
            .flatMap((c) => (c.tool_use_id ? [c.tool_use_id] : []))
        : [];
  return ids.flatMap((id) => {
    const name = names.get(id);
    return name ? [name] : [];
  });
}

/** A limited run's error, for the run page and the operator. */
export function limitError(harness: HarnessKind, limit: RateLimit): string {
  // A sentence of its own, so the reset time and what follows read apart from the CLI's text.
  const said = /[.!?]$/.test(limit.message)
    ? limit.message
    : `${limit.message}.`;
  return `${harness} ${LIMIT_HIT}: ${said}${limit.resetAt ? ` It resets at ${limit.resetAt}.` : ""}`;
}

function failed(error: string, durationMs: number): TurnOutcome {
  return {
    ok: false,
    sessionId: null,
    result: null,
    error,
    costUsd: 0,
    numTurns: null,
    durationMs,
  };
}

function assistantText(event: Record<string, unknown>): string | null {
  const message = event.message as
    | { content?: { type: string; text?: string }[] }
    | undefined;
  const text = message?.content
    ?.filter((c) => c.type === "text" && c.text)
    .map((c) => c.text)
    .join("\n");
  return text || null;
}
