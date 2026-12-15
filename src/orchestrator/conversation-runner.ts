// Runs one Conversation Turn (ADR 0007): a Foreman answers the Operator in a
// Conversation, read-only by reach. It sees its factory through a snapshot
// served by the conversation MCP server and may read GitHub issues and pull
// requests; it has no tool that records an action, no repository clone and
// none of the factory's external MCP servers. Its cost counts toward the
// factory's Daily Budget and toward no Work Item.
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Config } from "../config.ts";
import type {
  ConversationMessage,
  ConversationTurn,
  ScheduledTurn,
  Store,
} from "../db.ts";
import type { Definition } from "../definition/load.ts";
import { runTurn } from "../harness/claude.ts";
import type { ConversationSnapshot, WorkItemOffer } from "../mcp/types.ts";
import { openPrsModel } from "../intake/pull-request-sweep.ts";
import { agentCredentials, runLabels } from "../runner/docker.ts";
import {
  conversationDirs,
  dockerSpec,
  readOnlyCheckouts,
  type Workspace,
  writeInternal,
} from "../runner/workspace.ts";
import { quietTelemetry, type Telemetry } from "../telemetry/metrics.ts";
import { dailySpend } from "./daily-budget.ts";
import { hostForemanAllowed } from "./foreman-runner.ts";
import {
  harnessBins,
  NEVER,
  type RunControl,
  recordRunEnd,
  SHUT_DOWN,
  STOPPED,
} from "./run-support.ts";

const MCP_SERVER = fileURLToPath(
  new URL("../mcp/conversationMcp.ts", import.meta.url),
);
const NAKARA_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MCP_CODE = ["src", "node_modules", "package.json"]
  .map((p) => join(NAKARA_ROOT, p))
  .filter((p) => existsSync(p));
const IDLE_MS = 10 * 60_000;

/** What a Foreman may use in a Conversation: reads only (ADR 0007). */
export const CONVERSATION_TOOLS = [
  "mcp__nakara",
  "Read",
  "Grep",
  "Glob",
  "Bash(gh issue view:*)",
  "Bash(gh issue list:*)",
  "Bash(gh pr view:*)",
  "Bash(gh pr diff:*)",
  "Bash(gh pr checks:*)",
  "Bash(gh pr list:*)",
];

/** A fresh session reads at most this many of the latest messages. */
export const TRANSCRIPT_MESSAGES = 40;
/** `/work`, with an optional note, as the Operator's last message (#180). */
export const WORK_COMMAND = /^\/work(?:\s+([\s\S]*))?$/;

/** Each message in a prompt is cut to this many characters. */
const MESSAGE_CHARS = 8000;
/** The open and latest closed Work Items a snapshot holds. */
const SNAPSHOT_ITEMS = 200;

/** The messages a turn answers, as the Foreman reads them. */
export function conversationPrompt(
  messages: ConversationMessage[],
  slugs: ReadonlyMap<number, string>,
  factoryId: number,
  resumed: boolean,
): string {
  // A resumed session already holds everything up to its own last reply.
  const lastOwn = resumed
    ? messages.findLastIndex(
        (m) => m.author === "foreman" && m.factory_id === factoryId,
      )
    : -1;
  const unread = messages.slice(lastOwn + 1);
  const shown = resumed ? unread : unread.slice(-TRANSCRIPT_MESSAGES);
  const skipped = unread.length - shown.length;
  const who = (m: ConversationMessage) =>
    m.author === "operator"
      ? "Operator"
      : m.author === "nakara"
        ? "Nakara"
        : m.factory_id === factoryId
          ? "You"
          : `Foreman of ${slugs.get(m.factory_id ?? 0) ?? "another factory"}`;
  const cut = (body: string) =>
    body.length > MESSAGE_CHARS
      ? `${body.slice(0, MESSAGE_CHARS)}\n[… cut at ${MESSAGE_CHARS} characters]`
      : body;
  // An Automation started it (#151) and the Operator has not spoken yet.
  const automated =
    !messages.some((m) => m.author === "operator") &&
    messages[0]?.author === "nakara" &&
    Boolean(
      (JSON.parse(messages[0].meta ?? "{}") as { automation?: boolean })
        .automation,
    );
  // `/work [note]` as the last message (#180): draft a Work Item of it all.
  const last = messages.at(-1);
  const work =
    last?.author === "operator" ? WORK_COMMAND.exec(last.body.trim()) : null;
  return [
    ...(skipped > 0 ? [`[${skipped} earlier messages are not shown.]`] : []),
    ...shown.map((m) => `${who(m)}:\n${cut(m.body)}`),
    work
      ? `The Operator asks to make this whole thread a Work Item (/work)${work[1] ? `, and adds: ${work[1]}` : ""}. Read the whole thread, not only the last answer, and offer it now with offer_work_item: a short title, the repository if it is clear, and as its request every point that was decided or agreed, with who decided it, plus what is still open. Set \`spec: true\` when the scope is large (several parts, a design choice, or a change others depend on); work across repositories is Linked Work Items. Then say in two or three lines what you offered.`
      : automated
        ? "An Automation started this Conversation. Post first: do what its instructions ask, read-only, and say what you found. If work is needed, offer it with offer_work_item."
        : "Answer the Operator's last message.",
  ].join("\n\n");
}

/** The runtime contract of a Foreman in a Conversation. */
export function conversationSystemPrompt(
  def: Definition,
  repos: readonly Pick<
    Workspace["repos"][number],
    "slug" | "path" | "defaultBranch"
  >[],
): string {
  const checkouts = repos.length
    ? repos
        .map((r) => `- \`${r.slug}\` at \`${r.path}\` (${r.defaultBranch})`)
        .join("\n")
    : "- None: answer without reading code.";
  return `# Nakara runtime contract (foreman, conversation)

You are the foreman of the software factory "${def.factory.name}". The Operator is talking with you in a Conversation: a chat, not a Work Item.

## What you can do here
- Answer questions, brainstorm, and report on the factory's work.
- Read the factory through the \`nakara\` MCP tools: \`factory_status\`, \`list_work_items\`, \`get_work_item\`. They show the factory as it was when this turn started.
- For open pull requests use \`list_pull_requests\` first: it lists every open PR of the factory's repositories, with its checks, review state and Work Item, from Nakara's GitHub poll at no cost. When it names a repository as unreadable, or its \`readMinutesAgo\` is over 5, read that repository with \`gh pr list\` too. \`github_status\` says when GitHub was last polled, what failed, and why.
- For more on one issue or pull request, use \`gh issue view|list\` and \`gh pr view|diff|checks|list\`: one \`gh\` command per Bash call, with no \`;\`, \`&&\`, pipes or redirects, or it is refused.
- Read the code with Read, Grep and Glob in these read-only checkouts of the default branch:
${checkouts}

## What you cannot do here
- You cannot change anything: no agent is dispatched, no Work Item is created or changed, nothing is written to GitHub.
- When the Operator wants work done, offer it with \`offer_work_item\` (a short title, the repository if it is clear, a summary of what was agreed, as its request, and \`spec: true\` when the scope is large). The Operator sees a Make it a Work Item button on your answer and decides; nothing is created or started from this chat. Work across two repositories is Linked Work Items: offer the one that goes first, with the ones that wait for it in \`waiting\`, in order; an entry may name another factory.

## How to answer
- Be brief and concrete; use Markdown. Name Work Items by \`#id\` and title.
- Say what you did not check. Never invent a status, a number or a link.
`;
}

/** Runs Conversation Turns for one factory. */
export class ConversationRunner {
  private readonly store: Store;
  private readonly config: Config;
  private readonly control: RunControl;
  private readonly definition: () => Definition;
  private readonly slug: string | undefined;
  private readonly factories:
    | (() => { slug: string; repositories: string[] }[])
    | undefined;
  private readonly telemetry: Telemetry;

  constructor(
    store: Store,
    config: Config,
    control: RunControl,
    hooks: {
      definition: () => Definition;
      slug?: string | undefined;
      /** Every factory a linked offer may name (#148); only this one without. */
      factories?: () => { slug: string; repositories: string[] }[];
    },
    telemetry: Telemetry = quietTelemetry(),
  ) {
    this.store = store;
    this.config = config;
    this.control = control;
    this.definition = hooks.definition;
    this.slug = hooks.slug;
    this.factories = hooks.factories;
    this.telemetry = telemetry;
  }

  /** What the Foreman may read: its factory's Work Items and spend, now. */
  snapshot(
    def: Definition,
    factoryId: number,
    github?: ConversationSnapshot["github"],
  ): ConversationSnapshot {
    const factory = this.store.repos.factories.factoryById(factoryId);
    const spend = dailySpend(this.store, factoryId, new Date());
    return {
      factory: {
        slug: factory?.slug ?? "",
        name: factory?.name ?? def.factory.name,
      },
      repositories: def.factory.repositories.map((r) => `${r.owner}/${r.name}`),
      ...(this.factories && { factories: this.factories() }),
      dailyBudget: { capUsd: spend.capUsd, spentUsd: spend.spentUsd },
      items: this.store.repos.items
        .items({ factoryId })
        .slice(0, SNAPSHOT_ITEMS)
        .map((i) => ({
          id: i.id,
          title: i.title,
          stage: i.stage,
          status: i.status,
          repo: i.repo,
          costUsd: i.cost_usd,
          budgetUsd: i.budget_usd,
          issueUrl: i.issue_url,
          prUrl: i.pr_url,
          createdAt: i.created_at,
          updatedAt: i.updated_at,
          request: i.request.slice(0, 1000),
        })),
      agents: [...def.agents.values()]
        .filter((a) => a.type !== "FOREMAN" && a.type !== "REFLECT")
        .map((a) => ({
          name: a.name,
          type: a.type,
          description: a.description,
        })),
      ...(github && { github }),
    };
  }

  /**
   * GitHub as the GitHub poll last read it (#178): the open pull requests of
   * the factory's repositories, each with the Work Item whose Pull Request it
   * is, the repositories whose last read failed, and the last poll. Read
   * from the database, so a turn asks GitHub nothing.
   */
  private github(
    def: Definition,
    factoryId: number,
  ): ConversationSnapshot["github"] {
    const models = def.factory.repositories.map((r) => {
      const repo = `${r.owner}/${r.name}`;
      return { repo, ...openPrsModel(this.store, repo) };
    });
    const byPr = new Map(
      this.store.repos.items
        .items({ factoryId })
        .filter((i) => i.pr_url)
        .map((i) => [i.pr_url, { id: i.id, title: i.title }]),
    );
    const poll = this.store.getKv("github:lastPoll");
    const read = models
      .map((m) => m.at)
      .filter((at): at is string => at !== null)
      .sort();
    return {
      readAt: read[0] ?? null,
      pullRequests: models.flatMap((m) =>
        m.pullRequests.map((pr) => ({
          ...pr,
          workItem: byPr.get(pr.url) ?? null,
        })),
      ),
      unreadable: models.flatMap((m) =>
        m.error
          ? [{ repo: m.repo, error: m.error }]
          : m.at === null
            ? [{ repo: m.repo, error: "Not read yet by the GitHub poll." }]
            : [],
      ),
      truncated: models.filter((m) => m.truncated).map((m) => m.repo),
      lastPoll: poll ? JSON.parse(poll) : null,
    };
  }

  /** End a turn that never started, telling the Conversation why. */
  private refuse(turn: ConversationTurn, error: string): void {
    this.store.transaction(() => {
      this.store.repos.runs.finishRun(turn.id, {
        status: "failed",
        result: null,
        error,
        cost_usd: 0,
        num_turns: null,
        duration_ms: null,
        session_id: null,
        log_path: null,
      });
      this.store.repos.conversations.addMessage(turn.conversation_id, {
        author: "nakara",
        body: `The Foreman could not answer: ${error}`,
        meta: { turn: turn.id },
      });
    });
  }

  /** Run a queued turn to its end; it settles in the database whatever happens. */
  async run(scheduled: ScheduledTurn): Promise<void> {
    const turn = this.store.repos.runs.conversationTurn(scheduled.id);
    if (!turn || turn.status !== "queued") return;
    const def = this.definition();
    const log = this.telemetry.log.child({
      run_id: turn.id,
      conversation_id: turn.conversation_id,
      agent: def.foreman.name,
    });
    // The container sees `root` only; `internal` holds prompts, state and logs.
    const { root, internal } = conversationDirs(
      this.config.workDir,
      turn.conversation_id,
      turn.factory_id,
    );
    const turnDir = join(internal, `turn-${turn.id}`);
    await mkdir(root, { recursive: true });
    await mkdir(join(internal, "logs"), { recursive: true });
    await mkdir(turnDir, { recursive: true });

    // The foreman's secrets feed only its external MCP servers, which a
    // Conversation never gets, so none are read.
    // Without the checkouts the Foreman still answers, from the snapshot and GitHub.
    // How long each stage takes (#168), logged once per turn.
    const queuedMs = Math.max(0, Date.now() - Date.parse(turn.started_at));
    const checkoutAt = Date.now();
    let repos: Workspace["repos"] = [];
    let fetched = false;
    try {
      const checked = await readOnlyCheckouts(
        def,
        this.config,
        root,
        internal,
        this.config.conversationFetchSeconds * 1000,
      );
      fetched = checked.fetched ?? false;
      repos = checked;
    } catch (error) {
      log.warn("conversation.checkout_failed", { error });
    }
    const checkoutMs = Date.now() - checkoutAt;
    const sandboxAt = Date.now();

    const home = join(internal, "foreman-home");
    const fresh = !existsSync(home);
    let sandbox:
      | {
          docker: NonNullable<Awaited<ReturnType<typeof dockerSpec>>>;
          env: Record<string, string>;
        }
      | undefined;
    try {
      const spec = await dockerSpec(def, def.foreman.runner, {
        root,
        internal,
        repos,
      });
      if (spec) {
        await mkdir(home, { recursive: true });
        sandbox = {
          docker: {
            ...spec,
            mounts: [turnDir],
            readOnly: [root, ...(spec.readOnly ?? []), ...MCP_CODE],
            home,
          },
          env: await agentCredentials(
            def.foreman.harness.kind,
            "foreman",
            this.slug,
          ),
        };
      } else if (!hostForemanAllowed())
        throw new Error("the foreman's runner has no dockerImage");
    } catch (error) {
      if (!hostForemanAllowed()) {
        log.error("foreman.sandbox_unavailable", { error });
        this.refuse(
          turn,
          `it runs in a sandbox container and none is available (${String(error instanceof Error ? error.message : error).slice(0, 500)}).`,
        );
        return;
      }
      log.warn("foreman.host_run", { error });
    }

    const statePath = join(turnDir, "state.json");
    // Where offer_work_item leaves this turn's offer (#145).
    const offerPath = join(turnDir, "offer.json");
    const systemPromptFile = join(internal, `turn-${turn.id}.system.md`);
    await writeInternal(
      statePath,
      JSON.stringify(
        this.snapshot(def, turn.factory_id, this.github(def, turn.factory_id)),
      ),
    );
    await writeInternal(systemPromptFile, conversationSystemPrompt(def, repos));
    // A fresh container home has none of the sessions an earlier turn left.
    // The session the last turn of this factory left, now that it has ended.
    const resumeSession =
      sandbox && fresh
        ? undefined
        : (turn.session_id ??
          this.store.repos.runs.latestConversationSession(
            turn.conversation_id,
            turn.factory_id,
          ));
    const slugs = new Map(
      this.store.repos.factories.factories().map((f) => [f.id, f.slug]),
    );
    const prompt = conversationPrompt(
      this.store.repos.conversations.messages(turn.conversation_id),
      slugs,
      turn.factory_id,
      resumeSession !== undefined,
    );
    // Shutting down: the turn stays queued for after the restart.
    if (this.control.interrupting) return;

    const logPath = join(internal, "logs", `run-${turn.id}.jsonl`);
    this.store.markRunStarted(turn.id, logPath);
    const startedAt = Date.now();
    const sandboxMs = startedAt - sandboxAt;
    let firstTokenMs: number | null = null;
    this.telemetry.metrics.runWait.observe(
      { role: "foreman" },
      Math.max(0, startedAt - Date.parse(turn.started_at)) / 1000,
    );
    log.info("run.started", { harness: turn.harness, conversation: true });
    const controller = new AbortController();
    this.control.controllers.set(turn.id, controller);
    const tools: Record<string, number> = {};
    const live = this.control.live;
    live.begin(turn.conversation_id, turn.id);
    let firstToken = false;

    const outcome = await runTurn(
      {
        harness: def.foreman.harness.kind,
        // Chat answers with the Foreman's conversation model and effort (#168).
        model: def.foreman.conversation?.model ?? def.foreman.harness.model,
        effort: def.foreman.conversation?.effort ?? def.foreman.harness.effort,
        cwd: root,
        prompt,
        systemPromptFile,
        resumeSession,
        mcpConfig: {
          nakara: {
            command: sandbox ? "node" : process.execPath,
            args: [MCP_SERVER],
            env: { NAKARA_STATE: statePath, NAKARA_OFFER: offerPath },
          },
        },
        mcpConfigPath: join(internal, `turn-${turn.id}.mcp.json`),
        codexSessions: join(internal, "codex-sessions"),
        piSessions: join(internal, "pi-sessions"),
        permissionMode: "dontAsk",
        allowedTools: CONVERSATION_TOOLS,
        disallowedTools: NEVER,
        // No per-turn cap (Operator, 2026-12-12): the Daily Budget bounds it.
        idleTimeoutMs: IDLE_MS,
        logPath,
        ghGuard: join(internal, `turn-${turn.id}.gh`),
        ...(sandbox && {
          env: sandbox.env,
          docker: {
            ...sandbox.docker,
            labels: runLabels(turn.id, this.config.dataDir),
          },
        }),
        signal: controller.signal,
        onToolUse: (tool) => {
          tools[tool] = (tools[tool] ?? 0) + 1;
          this.store.countRunTool(turn.id, tool);
          live.tool(turn.id, tool);
        },
        onText: (text) => {
          if (!firstToken) {
            firstToken = true;
            firstTokenMs = Date.now() - startedAt;
            log.info("conversation.first_token", { ms: firstTokenMs });
          }
          live.text(turn.id, text);
        },
      },
      harnessBins(this.config),
    ).catch((error: unknown) => {
      // The scheduler fails the turn; nothing may stay streaming.
      live.end(turn.id);
      throw error;
    });
    // dontAsk refuses every tool outside the read list: a write attempt.
    const refused = outcome.denied ?? [];
    for (const tool of refused)
      log.warn("conversation.write_refused", { tool });
    this.control.controllers.delete(turn.id);
    // The Operator's Stop wins, even over a CLI that finished its answer
    // and reported success before it exited.
    const stopped = this.control.stopped.delete(turn.id);
    const shutDown =
      this.control.interrupting && controller.signal.aborted && !outcome.ok;
    const status = stopped
      ? "cancelled"
      : outcome.ok
        ? "succeeded"
        : shutDown
          ? "interrupted"
          : controller.signal.aborted
            ? "cancelled"
            : "failed";
    const error = stopped
      ? STOPPED
      : status === "interrupted"
        ? SHUT_DOWN
        : outcome.error;
    log.info("conversation.timing", {
      queue_ms: queuedMs,
      checkout_ms: checkoutMs,
      fetched,
      sandbox_ms: sandboxMs,
      first_token_ms: firstTokenMs,
      total_ms: Date.now() - checkoutAt + queuedMs,
      model: def.foreman.conversation?.model ?? def.foreman.harness.model,
    });
    const written = live.written(turn.id).trim();
    const offer = readOffer(offerPath);
    // What streamed ends before the stored answer replaces it, so no late
    // delta follows the answer.
    live.end(turn.id);
    this.store.transaction(() => {
      this.store.repos.runs.finishRun(turn.id, {
        status,
        result: outcome.result,
        error,
        cost_usd: outcome.costUsd,
        num_turns: outcome.numTurns,
        duration_ms: outcome.durationMs,
        session_id: outcome.sessionId,
        log_path: logPath,
      });
      this.store.repos.conversations.addMessage(
        turn.conversation_id,
        stopped && written
          ? {
              // What it wrote before the Operator stopped it, kept and billed.
              author: "foreman",
              factoryId: turn.factory_id,
              runId: turn.id,
              body: written,
              meta: { tools, costUsd: outcome.costUsd, stopped: true },
            }
          : outcome.ok && outcome.result && !stopped
            ? {
                author: "foreman",
                factoryId: turn.factory_id,
                runId: turn.id,
                body: outcome.result,
                meta: {
                  tools,
                  costUsd: outcome.costUsd,
                  ...(refused.length && { refused }),
                  ...(offer && { offer }),
                },
              }
            : {
                author: "nakara",
                body: stopped
                  ? "Stopped before the Foreman answered."
                  : status === "interrupted"
                    ? "Nakara shut down before the Foreman answered. Ask again."
                    : `The Foreman could not answer: ${(outcome.error ?? "it gave no answer").slice(0, 1500)}`,
                meta: { turn: turn.id },
              },
      );
    });
    recordRunEnd(this.telemetry, log, turn, {
      status,
      stopped,
      startedAt,
      costUsd: outcome.costUsd,
      error,
    });
  }
}

/** The offer a turn's MCP server left, if it left a well-formed one. */
function readOffer(path: string): WorkItemOffer | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  const entry = (raw: unknown): Omit<WorkItemOffer, "waiting"> | undefined => {
    const o = raw as Partial<WorkItemOffer> | null;
    return typeof o?.title === "string" &&
      typeof o.summary === "string" &&
      (o.repository === null || typeof o.repository === "string") &&
      (o.factory === undefined || typeof o.factory === "string") &&
      (o.spec === undefined || typeof o.spec === "boolean")
      ? {
          title: o.title,
          ...(o.factory !== undefined && { factory: o.factory }),
          repository: o.repository,
          summary: o.summary,
          ...(o.spec !== undefined && { spec: o.spec }),
        }
      : undefined;
  };
  const first = entry(raw);
  if (!first) return undefined;
  // Linked Work Items (#148): every one well-formed, or none offered.
  const waiting = (raw as { waiting?: unknown }).waiting;
  if (waiting === undefined) return first;
  const linked = Array.isArray(waiting) ? waiting.map(entry) : [undefined];
  return linked.every((e) => e !== undefined)
    ? { ...first, waiting: linked as Omit<WorkItemOffer, "waiting">[] }
    : undefined;
}

/**
 * Stop a Conversation Turn: a running one is aborted and settles as
 * cancelled when its process exits; a queued one is cancelled now. Either
 * way its Conversation says so. Only a queued or running turn can be stopped.
 */
export function stopConversationTurn(
  store: Store,
  control: RunControl,
  turn: ConversationTurn,
):
  | { ok: true; run: ConversationTurn }
  | { ok: false; code: "policy"; reason: string } {
  const controller = control.controllers.get(turn.id);
  if (turn.status === "running" && controller) {
    control.stopped.add(turn.id);
    control.live.stop(turn.id);
    controller.abort();
    return { ok: true, run: turn };
  }
  if (turn.status !== "queued" && turn.status !== "running")
    return {
      ok: false,
      code: "policy",
      reason: `Only a queued or running turn can be stopped. This turn is ${turn.status}.`,
    };
  // Queued, or running in no process of this Nakara: nothing to kill.
  store.transaction(() => {
    store.repos.runs.finishRun(turn.id, {
      status: "cancelled",
      result: null,
      error: STOPPED,
      cost_usd: turn.cost_usd,
      num_turns: turn.num_turns,
      duration_ms: null,
      session_id: null,
      log_path: turn.log_path,
    });
    store.repos.conversations.addMessage(turn.conversation_id, {
      author: "nakara",
      body: "Stopped before the Foreman answered.",
      meta: { turn: turn.id },
    });
  });
  return { ok: true, run: turn };
}
