import {
  ATTACHMENTS_DIR,
  itemFilesDir,
  stageAttachments,
} from "../runner/attachments.ts";
import { connectorsOf } from "../definition/connectors.ts";
import { pickSecrets } from "../secrets.ts";
import { refreshIfDue } from "./connector-oauth.ts";
import { connectorCallRecorder } from "./conversation-connectors.ts";
import { isAuthFailure } from "../harness/auth.ts";
import { mcpTool, writesLike } from "../domain/write-tools.ts";
import { join } from "node:path";

import { assertPlainDir } from "../runner/plain-dir.ts";
import { keepPlan, reportSetup } from "./prepared.ts";
import { currentPlan, itemRules } from "../domain/repository-plan.ts";
import type { Config } from "../config.ts";
import {
  policyState,
  type Run,
  type ScheduledRun,
  type Store,
  type WorkItem,
} from "../db.ts";
import type {
  AgentDef,
  Definition,
  ResolvedHarness,
} from "../definition/load.ts";
import { runsUsed } from "../domain/policy.ts";
import {
  findUnpushed,
  GH_PR,
  type PrHead,
  type PrIO,
  unpushedRefusal,
} from "../domain/pushed.ts";
import { reviewVerdict } from "../domain/review.ts";
import { runTurn, type TurnOutcome } from "../harness/claude.ts";
import type { RateLimit } from "../harness/limits.ts";
import {
  agentCredentials,
  runLabels,
  type DockerSpec,
} from "../runner/docker.ts";
import {
  collectProof,
  EVIDENCE_DIR,
  PROOF_DIR,
  type Proof,
  stageEvidence,
} from "../runner/evidence.ts";
import { runVerify, type Verifier } from "../runner/verify.ts";
import { type CiReader, GH_CI, verifyOnCi } from "./ci-verify.ts";
import {
  endSnapshots,
  pushedDiff,
  recordDiff,
  startSnapshots,
} from "../runner/snapshot.ts";
import {
  dockerSpec,
  internalDir,
  prepareWorkspace,
  removeAttempt,
  startsInMeta,
  type Workspace,
  writeInternal,
} from "../runner/workspace.ts";
import { quietTelemetry, type Telemetry } from "../telemetry/metrics.ts";
import {
  type AttemptEnd,
  applyPick,
  budgetCap,
  endAttempt,
  racing,
  reportRun,
  verifyWords,
} from "./attempts.ts";
import {
  agentSystemPrompt,
  clip,
  type PickEntry,
  pickSystemPrompt,
} from "./prompts.ts";
import {
  type FallbackOf,
  fallbackOf,
  type PendingRun,
  recordFallback,
  waitForReset,
} from "./limit-wait.ts";
import { readLearnings } from "../definition/write.ts";
import { applyReflection, countUnchecked } from "./reflect.ts";
import { applyScore, queueScores } from "./score.ts";
import {
  ended,
  harnessBins,
  NEVER,
  type RunControl,
  type RunEnd,
  reachedBudget,
  recordRunEnd,
  reportStopped,
  resolveMcp,
  SHUT_DOWN,
  STOPPED,
} from "./run-support.ts";
import {
  clearVerify,
  clearVerifyDue,
  latestVerify,
  recordVerify,
  type VerifyResult,
  currentRepoVerify,
  currentVerify,
  verifyLogPath,
  verifyDueFor,
  verifyPaused,
  verifySummary,
} from "./verify.ts";

const READ_ONLY_EXTRA = [
  "Edit",
  "Write",
  "NotebookEdit",
  "Bash(git commit:*)",
  "Bash(git push:*)",
  "Bash(gh pr review:*)",
  "Bash(gh pr comment:*)",
  "Bash(gh pr edit:*)",
  "Bash(gh issue comment:*)",
];

/** Runs one queued agent run to its end: prepares it, runs the harness, and reports the result to the foreman. */
export class AgentRunner {
  private readonly store: Store;
  private readonly config: Config;
  private readonly control: RunControl;
  /** The applied definition; throws when none is loaded. */
  private readonly definition: () => Definition;
  private readonly telemetry: Telemetry;
  /** Runs the harness; tests replace it. */
  private readonly turn: typeof runTurn;
  /** Reads the PR head on GitHub; tests replace it. */
  private readonly pr: PrIO;
  /** The factory's slug, which picks its agent token; none when standalone. */
  private readonly slug: string | undefined;
  /** Runs a repository's verify commands; tests replace it. */
  private readonly verifier: Verifier;
  /** Reads a pull request's CI for `verifyOnCi`; tests replace it. */
  private readonly ci: CiReader;

  constructor(
    store: Store,
    config: Config,
    control: RunControl,
    definition: () => Definition,
    telemetry: Telemetry = quietTelemetry(),
    turn: typeof runTurn = runTurn,
    pr: PrIO = GH_PR,
    slug?: string,
    verifier: Verifier = runVerify,
    ci: CiReader = GH_CI,
  ) {
    this.store = store;
    this.config = config;
    this.control = control;
    this.definition = definition;
    this.telemetry = telemetry;
    this.turn = turn;
    this.pr = pr;
    this.slug = slug;
    this.verifier = verifier;
    this.ci = ci;
  }

  /** Items whose verify the Operator re-runs now. */
  private readonly reverifying = new Set<number>();

  /** Whether the Operator's re-run of the item's verify is in progress. */
  isReverifying(itemId: number): boolean {
    return this.reverifying.has(itemId);
  }

  /**
   * The Operator re-runs the item's verify on its PR head now (#91), with the
   * live definition's plan: no implementation run, no revision spent. It
   * waits while a run of the item runs or is queued (that run verifies on
   * its own). The result replaces the item's verify like any other, and the
   * foreman hears it as a `verify_rerun` event; a paused item resumes.
   * `done` settles when the verify ends; the caller pumps then.
   */
  reverify(
    itemId: number,
  ):
    | { ok: false; code: "not_found" | "policy"; reason: string }
    | { ok: true; done: Promise<VerifyResult | null> } {
    const refuse = (reason: string) => ({
      ok: false as const,
      code: "policy" as const,
      reason,
    });
    const item = this.store.item(itemId);
    if (!item)
      return { ok: false, code: "not_found", reason: "Work item not found." };
    if (item.stage === "complete" || item.stage === "cancelled")
      return refuse("The work item is closed.");
    const prUrl = item.pr_url;
    if (!prUrl || item.pr_merged)
      return refuse("The work item has no open pull request to verify.");
    if (this.reverifying.has(itemId))
      return refuse("Verify is already running for this work item.");
    const runs = this.store.runs(itemId);
    if (runs.some((r) => r.status === "running" || r.status === "queued"))
      return refuse(
        "A run of this work item is running or queued, and an implementation run verifies when it ends. Re-run verify once it is done.",
      );
    const live = this.liveDefinition();
    const plan = live && currentVerify(live, live, prUrl);
    if (!plan)
      return refuse(
        "The definition lists no verify commands for this pull request's repository.",
      );
    // The output goes beside the last implementation run's log, where the run page shows it.
    const implement = runs.findLast(
      (r) => r.agent_type === "IMPLEMENT" && r.log_path,
    );
    if (!implement?.log_path)
      return refuse("No implementation run of this work item has a log yet.");
    const repo = `${plan.config.owner}/${plan.config.name}`;
    this.store.addMessage(
      itemId,
      "human",
      `Re-running verify on ${repo}: ${plan.config.commands.map((c) => `\`${c}\``).join(", ")}.`,
    );
    const done = this.launchVerify(itemId, prUrl, plan.def, implement, {
      event: "verify_rerun",
      failed: "Verify could not be re-run",
    });
    return { ok: true, done };
  }

  /**
   * Verify the head of the PR the foreman recorded, when it is due (#98):
   * the run that opened the PR ended before the PR was recorded, so nothing
   * verified it. Waits while a run of the item runs or is queued (an
   * implementation run verifies when it ends, which ends the due verify).
   * Without a verify plan or an implementation run's log, nothing is due any
   * more. The foreman hears the result as a `pr_verified` event. Null when
   * no verify started.
   */
  verifyDue(itemId: number): Promise<VerifyResult | null> | null {
    const prUrl = verifyDueFor(this.store, itemId);
    if (!prUrl || this.reverifying.has(itemId)) return null;
    const runs = this.store.runs(itemId);
    if (runs.some((r) => r.status === "running" || r.status === "queued"))
      return null;
    const live = this.liveDefinition();
    const plan = live && currentVerify(live, live, prUrl);
    const implement = runs.findLast(
      (r) => r.agent_type === "IMPLEMENT" && r.log_path,
    );
    if (!plan || !implement) {
      clearVerifyDue(this.store, itemId);
      return null;
    }
    return this.launchVerify(itemId, prUrl, plan.def, implement, {
      event: "pr_verified",
      failed: "Nakara could not verify the pull request",
    });
  }

  /**
   * Verify the PR head now, beside the implementation run's log, and record
   * the result: a factory message, the foreman's event, and a paused item
   * resumes. Settles when the verify ends; never rejects.
   */
  private launchVerify(
    itemId: number,
    prUrl: string,
    def: Definition,
    implement: Run,
    opts: { event: "verify_rerun" | "pr_verified"; failed: string },
  ): Promise<VerifyResult | null> {
    // biome-ignore lint/style/noNonNullAssertion: The callers pick a run with a log.
    const logPath = implement.log_path!;
    const log = this.telemetry.log.child({
      item_id: itemId,
      run_id: implement.id,
    });
    this.reverifying.add(itemId);
    return (async (): Promise<VerifyResult | null> => {
      try {
        const head = await this.pr.readPrHead(prUrl);
        const controller = new AbortController();
        const result = await this.verify(
          def,
          itemId,
          implement.id,
          // The runner the implementation agent had, when the repository names none.
          def.agents.get(implement.agent) ?? { runner: undefined },
          { prUrl, head },
          logPath,
          controller.signal,
          log,
        );
        if (!result) return null;
        this.store.transaction(() => {
          recordVerify(this.store, itemId, result);
          this.store.addMessage(itemId, "factory", verifySummary(result));
          // biome-ignore lint/style/noNonNullAssertion: Work items are never deleted.
          const now = this.store.item(itemId)!;
          if (now.stage === "complete" || now.stage === "cancelled") return;
          // A due verify that could not run pauses the item, as after an
          // implementation run; a re-run the Operator pressed resumes it.
          if (opts.event === "pr_verified" && result.status === "error") {
            this.store.updateItem(itemId, { status: "paused" });
            this.store.addMessage(itemId, "factory", verifyPaused(result));
          } else if (now.status === "paused")
            this.store.updateItem(itemId, { status: "active" });
          this.store.addEvent(itemId, opts.event, {
            status: result.status,
            summary: verifySummary(result),
          });
        });
        return result;
      } catch (error) {
        log.warn("verify.launch_failed", { event: opts.event, error });
        this.store.transaction(() => {
          this.store.addMessage(
            itemId,
            "factory",
            `${opts.failed}: ${String(error).slice(0, 500)}${opts.event === "pr_verified" ? "\nReview and handoff wait for it. Press Re-run verify on the work item's page, or send a message to go on without it." : ""}`,
          );
          // A due verify the foreman waits on must not hang unseen.
          if (opts.event === "pr_verified")
            this.store.updateItem(itemId, { status: "paused" });
        });
        return null;
      } finally {
        this.reverifying.delete(itemId);
      }
    })();
  }

  /** The definition live now, or null when none is loaded. */
  private liveDefinition(): Definition | null {
    try {
      return this.definition();
    } catch {
      return null;
    }
  }

  async run(scheduled: ScheduledRun): Promise<void> {
    const def = this.definition();
    // The scheduler reads a few columns; the input is read once the run starts.
    // biome-ignore lint/style/noNonNullAssertion: Runs are never deleted, so the scheduled run exists.
    const queued = this.store.runById(scheduled.id)!;
    // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
    const item = this.store.item(queued.item_id)!;
    // A score run's agent is its scorer's judge; a pick run's the factory's first REVIEW agent (#23).
    const agent =
      queued.agent_type === "SCORE"
        ? def.scorers.get(queued.agent)?.agent
        : queued.agent_type === "PICK"
          ? [...def.agents.values()].find((a) => a.type === "REVIEW")
          : def.agents.get(queued.agent);
    // One of the item's Best-of-N attempts still racing, not yet picked (#23).
    const racer = racing(this.store, queued);
    // Mark started before any await so the next pump cannot start it twice.
    const logPath = join(
      internalDir(this.config.workDir, item.id),
      "logs",
      `run-${queued.id}.jsonl`,
    );
    // A queued run's started_at is when it was queued, until it starts.
    const startedAt = Date.now();
    const waited =
      Math.max(0, startedAt - Date.parse(queued.started_at)) / 1000;
    this.store.markRunStarted(queued.id, logPath);
    const log = this.telemetry.log.child({
      item_id: item.id,
      run_id: queued.id,
      agent: queued.agent,
    });
    this.telemetry.metrics.runWait.observe({ role: "agent" }, waited);
    log.info("run.started", { harness: queued.harness, wait_s: waited });
    const recordEnd = (end: Omit<RunEnd, "startedAt">) =>
      recordRunEnd(this.telemetry, log, queued, { ...end, startedAt });
    // Registered before any await so the run can be stopped while it prepares.
    const controller = new AbortController();
    this.control.controllers.set(queued.id, controller);
    // A reflect run reports to the Inbox and a score run to its scores, not
    // the foreman: neither must wake a turn.
    const reports =
      queued.agent_type !== "REFLECT" && queued.agent_type !== "SCORE";

    const fail = (error: string) => {
      this.control.controllers.delete(queued.id);
      this.control.stopped.delete(queued.id);
      this.store.finishRun(queued.id, {
        status: "failed",
        result: null,
        error,
        cost_usd: 0,
        num_turns: null,
        duration_ms: 0,
        session_id: queued.session_id,
        log_path: logPath,
      });
      if (reports)
        reportRun(this.store, queued, "agent_report", {
          runId: String(queued.id),
          agent: queued.agent,
          status: "failed",
          error,
        });
      // A score run that never ran counts as a failed judgment by itself (scores.ts).
      else if (queued.agent_type === "REFLECT")
        countUnchecked(this.store, item.factory_id);
      recordEnd({ status: "failed", costUsd: 0, error });
    };
    if (!agent)
      return fail(
        `Agent "${queued.agent}" is no longer in the factory definition.`,
      );
    // A run queued on one of the agent's fallbacks runs there; any other on its harness.
    const harnesses = [agent.harness, ...agent.fallback];
    const harness =
      harnesses.find(
        (h) => h.kind === queued.harness && (h.model ?? null) === queued.model,
      ) ?? agent.harness;
    // Only claude takes a budget cap; no harness starts on a spent budget,
    // e.g. a resume queued before other runs spent it.
    // The picked attempt continues (#23): the others go before it starts.
    if (queued.attempt && !racer) await this.discardLosers(def, item, log);
    if (item.cost_usd >= item.budget_usd)
      return fail(
        `The budget is spent ($${item.cost_usd.toFixed(2)} of $${item.budget_usd.toFixed(2)}), so the run did not start. Raise the budget to continue.`,
      );
    let ws: Workspace;
    try {
      ws = await prepareWorkspace(
        def,
        item.id,
        this.config,
        item.repo,
        this.config.containerClaudeBin,
        queued.attempt,
        currentPlan(item, def)?.repositories,
      );
      item.repository_plan = keepPlan(this.store, item.id, def);
      reportSetup(this.store, item.id, ws);
    } catch (error) {
      return fail(
        `Could not prepare the workspace: ${String(error).slice(0, 1500)}`,
      );
    }
    let secrets: Record<string, string>;
    try {
      // The factory's Connectors this agent gets, signed in with OAuth, are
      // refreshed here on the host when due (#243).
      for (const c of connectorsOf(def))
        if (c.name in agent.mcpServers)
          await refreshIfDue(
            this.store,
            this.config.secretsPath,
            item.factory_id,
            c.name,
          );
      secrets = await pickSecrets(this.config.secretsPath, agent.secrets);
    } catch (error) {
      return fail(
        `Could not read the agent's secrets: ${(error as Error).message}`,
      );
    }
    for (const value of Object.values(secrets)) log.addSecret(value);
    const env = { NAKARA_ITEM: String(item.id), NAKARA_LABEL: def.label };
    let docker: DockerSpec | undefined;
    try {
      docker = await dockerSpec(def, agent.runner, ws);
      if (docker)
        Object.assign(
          env,
          await agentCredentials(harness.kind, "agent", this.slug),
        );
    } catch (error) {
      return fail(
        `Could not prepare the ${agent.runner} runner: ${String(error).slice(0, 1500)}`,
      );
    }

    const systemPromptFile = join(ws.internal, `run-${queued.id}.system.md`);
    // A reviewer opens the latest screenshots itself; any other agent finds none.
    // A copy that fails leaves the reviewer the written record, as before #161.
    let evidence: Proof[] = [];
    try {
      evidence = await stageEvidence(
        agent.type === "REVIEW" && queued.agent_type !== "PICK"
          ? this.store.latestEvidence(item.id)
          : [],
        join(ws.root, EVIDENCE_DIR),
      );
    } catch (error) {
      log.info("evidence.stage_failed", { error: String(error).slice(0, 500) });
    }
    // In a container the staged copy is also a read-only mount inside the writable root.
    if (docker && evidence.length)
      docker.readOnly = [
        ...(docker.readOnly ?? []),
        join(ws.root, EVIDENCE_DIR),
      ];
    // The Operator's files from the Conversation (#182), for every agent.
    let attachments: string[] = [];
    try {
      attachments = await stageAttachments(
        this.store.repos.conversationFiles.ofItem(item.id),
        itemFilesDir(ws.internal),
        join(ws.root, ATTACHMENTS_DIR),
      );
    } catch (error) {
      log.info("attachments.stage_failed", {
        error: String(error).slice(0, 500),
      });
    }
    if (docker && attachments.length)
      docker.readOnly = [
        ...(docker.readOnly ?? []),
        join(ws.root, ATTACHMENTS_DIR),
      ];
    await writeInternal(
      systemPromptFile,
      queued.agent_type === "PICK"
        ? pickSystemPrompt(
            def,
            agent,
            ws,
            item,
            await this.pickEntries(item, ws, log),
          )
        : agentSystemPrompt(
            def,
            agent,
            ws,
            item,
            evidence,
            attachments,
            queued.attempt
              ? {
                  k: queued.attempt,
                  of: this.store.repos.attempts.of(item.id).length,
                  racing: racer,
                }
              : null,
            // A reflect run's brief lists them, each with its id and mistake.
            agent.type === "REFLECT" ? [] : await readLearnings(def.root),
          ) + agent.instructions,
    );
    const meta = startsInMeta(
      ws,
      queued.agent_type === "PICK" ? "PICK" : agent.type,
    );
    // Recorded before the harness starts: the run page diffs a live run against it.
    const started = await startSnapshots(ws.repos);
    this.store.setRunSnapshots(queued.id, started);
    const readOnly =
      queued.agent_type === "PICK" ||
      agent.type === "REVIEW" ||
      agent.type === "REFLECT" ||
      agent.type === "SCORE";
    // A follow-up queued behind a running turn resumes the session that turn
    // left behind; an attempt's run only ever its own (#23).
    const session = queued.session_id
      ? queued.attempt
        ? queued.session_id
        : (this.store.latestAgentSession(item.id, agent.name, queued.id) ??
          queued.session_id)
      : undefined;
    // Calls through the factory's Connectors that this agent gets (#243).
    const connectorCalls = connectorCallRecorder(
      this.store,
      { id: queued.id, factoryId: item.factory_id, conversationId: null },
      connectorsOf(def)
        .map((c) => c.name)
        .filter((name) => name in agent.mcpServers),
    );
    const outcome = await this.turn(
      {
        harness: harness.kind,
        model: harness.model,
        effort: harness.effort,
        cwd: meta ?? ws.root,
        project: meta !== null,
        prompt: queued.input,
        systemPromptFile,
        resumeSession: session,
        sessionSpentUsd: this.store.repos.runs.sessionCost(session),
        onSessionCost: (usd) =>
          this.store.repos.runs.setSessionCost(queued.id, usd),
        onSession: (id) => this.store.setRunSession(queued.id, id),
        onTool: (tool) => {
          log.info("tool.called", {
            tool,
            ...(writesLike(mcpTool(tool)) && { write: true }),
          });
          this.store.countRunTool(queued.id, tool);
          connectorCalls.onUse(tool);
        },
        onToolError: (tool) => connectorCalls.onError(tool),
        mcpConfig: Object.keys(agent.mcpServers).length
          ? resolveMcp(agent.mcpServers, secrets)
          : undefined,
        mcpConfigPath: join(ws.internal, `run-${queued.id}.mcp.json`),
        codexSessions: join(ws.internal, "codex-sessions"),
        piSessions: join(ws.internal, "pi-sessions"),
        permissionMode: "bypassPermissions",
        disallowedTools: readOnly ? [...NEVER, ...READ_ONLY_EXTRA] : NEVER,
        maxBudgetUsd: budgetCap(this.store, item, queued),
        idleTimeoutMs: agent.idleTimeoutMinutes * 60_000,
        logPath,
        // Its gh refuses a body starting with /nakara, the Operator's trigger.
        ghGuard: join(ws.internal, `run-${queued.id}.gh`),
        env,
        docker: docker && {
          ...docker,
          labels: runLabels(queued.id, this.config.dataDir),
        },
        signal: controller.signal,
      },
      harnessBins(this.config),
    );
    if (started.length) {
      const snapshots = await endSnapshots(ws.repos, started);
      this.store.setRunSnapshots(queued.id, snapshots);
      // Written before the run ends: the page of an ended run reads this file.
      await recordDiff(logPath, snapshots, ws.repos).catch(() => undefined);
    }
    // An attempt pushes a branch and opens no PR (#23): Nakara checks and
    // verifies that branch instead.
    const attemptEnd =
      racer && outcome.ok
        ? await this.attemptEnd(
            def,
            item,
            queued,
            agent,
            ws,
            logPath,
            controller.signal,
            log,
          )
        : null;
    const pushed =
      outcome.ok && agent.type === "IMPLEMENT" && !racer
        ? await this.unpushed(item.id, log)
        : null;
    const notOnPr = pushed && "notOnPr" in pushed ? pushed.notOnPr : null;
    // Only work Nakara saw on the PR is verified, before the foreman hears of it.
    const verified =
      pushed && "onPr" in pushed
        ? await this.verify(
            def,
            item.id,
            queued.id,
            agent,
            pushed.onPr,
            logPath,
            controller.signal,
            log,
          )
        : null;
    // An attempt's screenshots would reach the reviewer even if it loses: the
    // picked attempt proves its work again when it opens the PR.
    const proof =
      outcome.ok && agent.type === "IMPLEMENT" && !racer
        ? await this.proof(ws, queued.id, startedAt, log)
        : null;
    this.control.controllers.delete(queued.id);
    const stopped = this.control.stopped.delete(queued.id) && !outcome.ok;
    // biome-ignore lint/style/noNonNullAssertion: Work items are never deleted.
    const spentBefore = this.store.item(item.id)!.cost_usd;
    // A run that finished as the drain ran out reports as usual.
    if (
      this.control.interrupting &&
      controller.signal.aborted &&
      !outcome.ok &&
      !stopped
    ) {
      const interrupted = this.store.transaction(() => {
        const { status, error } = this.store.interruptRun(
          queued.id,
          ended(outcome),
          SHUT_DOWN,
        );
        if (status === "failed" && reports)
          reportRun(this.store, queued, "agent_report", {
            runId: String(queued.id),
            agent: agent.name,
            status,
            error,
          });
        return { status, error };
      });
      recordEnd({
        ...interrupted,
        costUsd: outcome.costUsd,
        reachedBudget: reachedBudget(this.store, item.id, spentBefore),
      });
      return;
    }
    const status = outcome.ok
      ? "succeeded"
      : controller.signal.aborted
        ? "cancelled"
        : "failed";
    // A reflect run that hits a limit fails as before: Nakara starts it, the item does not wait on it.
    const limit =
      status === "failed" && !stopped && reports
        ? (outcome.limit ?? null)
        : null;
    if (limit) {
      this.store.transaction(() =>
        this.limited(queued, agent, harness, session, outcome, limit, logPath),
      );
      recordEnd({
        status,
        costUsd: outcome.costUsd,
        reachedBudget: reachedBudget(this.store, item.id, spentBefore),
        error: outcome.error,
      });
      return;
    }
    // A harness that refused its login fails every run alike (#88): a fresh
    // dispatch that did no work moves to the next fallback harness of another
    // kind, and the Inbox asks the Operator for a new login either way.
    const authNext =
      status === "failed" &&
      !stopped &&
      reports &&
      !session &&
      !outcome.numTurns &&
      isAuthFailure(harness.kind, outcome.error) &&
      !runsUsed(policyState(this.store.item(item.id) ?? item))
        ? [agent.harness, ...agent.fallback]
            .slice([agent.harness, ...agent.fallback].indexOf(harness) + 1)
            .find((h) => h.kind !== harness.kind)
        : undefined;
    if (authNext) {
      this.store.transaction(() =>
        this.retryOnFallback(
          queued,
          agent,
          harness,
          authNext,
          outcome,
          logPath,
          {
            reason: outcome.error ?? "login refused",
            resetAt: null,
            why: `could not log in to ${harness.kind}: ${outcome.error}`,
          },
        ),
      );
      recordEnd({
        status,
        costUsd: outcome.costUsd,
        reachedBudget: reachedBudget(this.store, item.id, spentBefore),
        error: outcome.error,
      });
      return;
    }
    this.store.transaction(() => {
      this.store.finishRun(queued.id, {
        status,
        result: outcome.result,
        error: stopped ? STOPPED : outcome.error,
        cost_usd: outcome.costUsd,
        num_turns: outcome.numTurns,
        duration_ms: outcome.durationMs,
        session_id: outcome.sessionId ?? queued.session_id,
        log_path: logPath,
        review_verdict:
          agent.type === "REVIEW" &&
          queued.agent_type !== "PICK" &&
          status === "succeeded"
            ? reviewVerdict(outcome.result)
            : null,
      });
      this.store.addCost(item.id, outcome.costUsd);
      if (proof?.proofs.length)
        this.store.addEvidence(item.id, queued.id, proof.proofs);
      if (verified) recordVerify(this.store, item.id, verified);
      if (queued.agent_type === "SCORE") {
        const done = applyScore(this.store, def, queued, {
          ok: status === "succeeded",
          report: outcome.result,
          error: stopped ? STOPPED : (outcome.error ?? status),
        });
        log.info("score.done", {
          label: done.label ?? undefined,
          reason: done.reason ?? undefined,
        });
      } else if (!reports) {
        if (status !== "succeeded") countUnchecked(this.store, item.factory_id);
        else {
          const done = applyReflection(
            this.store,
            item,
            queued.id,
            outcome.result,
          );
          log.info("reflect.done", {
            learning_id: done.learningId ?? undefined,
            recurrences: done.recurrences,
            reason: done.reason ?? undefined,
          });
        }
      } else if (stopped) reportStopped(this.store, queued);
      else if (queued.agent_type === "PICK")
        applyPick(this.store, item.id, {
          ok: status === "succeeded",
          report: outcome.result,
          error: outcome.error ?? status,
        });
      else if (racer)
        endAttempt(
          this.store,
          queued,
          attemptEnd ?? {
            status: "out",
            reason:
              status === "cancelled"
                ? "its run was cancelled"
                : `its run failed: ${(outcome.error ?? status).slice(0, 500)}`,
          },
        );
      else if (status !== "cancelled")
        this.store.addEvent(item.id, "agent_report", {
          runId: String(queued.id),
          agent: agent.name,
          status,
          report: outcome.result ?? undefined,
          error: outcome.error ?? undefined,
          notOnPr: notOnPr ?? undefined,
          verify: verified ? verifySummary(verified) : undefined,
          proof: proof?.summary,
        });
      // A sampled report is judged; the foreman does not wait for it.
      // An attempt's report is judged once it is picked (#23, slice 3).
      if (
        reports &&
        status === "succeeded" &&
        !racer &&
        queued.agent_type !== "PICK"
      ) {
        const finished = this.store.runById(queued.id);
        if (finished) queueScores(this.store, def, item, finished);
      }
      // A verify that could not run says nothing about the change: the Operator decides.
      if (verified?.status === "error" && status === "succeeded") {
        this.store.updateItem(item.id, { status: "paused" });
        this.store.addMessage(item.id, "factory", verifyPaused(verified));
      }
    });

    if (notOnPr) log.warn("run.unpushed", { message: notOnPr });
    recordEnd({
      status,
      stopped,
      costUsd: outcome.costUsd,
      reachedBudget: reachedBudget(this.store, item.id, spentBefore),
      error: outcome.error,
    });
  }

  /**
   * Fails a fresh dispatch that its harness refused and queues its brief on
   * the next harness as a new run, which counts like any run. The foreman
   * hears nothing: the brief goes on.
   */
  private retryOnFallback(
    queued: Run,
    agent: AgentDef,
    harness: ResolvedHarness,
    next: ResolvedHarness,
    outcome: TurnOutcome,
    logPath: string,
    refusal: { reason: string; resetAt: string | null; why: string },
  ): void {
    // biome-ignore lint/style/noNonNullAssertion: Work items are never deleted.
    const item = this.store.item(queued.item_id)!;
    const moved = this.store.createRun({
      item_id: item.id,
      role: "agent",
      agent: agent.name,
      agent_type: agent.type,
      harness: next.kind,
      model: next.model ?? null,
      session_id: null,
      status: "queued",
      input: queued.input,
      counts_review: queued.counts_review,
      attempt: queued.attempt,
    });
    this.store.finishRun(queued.id, {
      status: "failed",
      result: outcome.result,
      error: `${outcome.error} Run #${moved.id} retries the brief on ${next.kind}.`,
      cost_usd: outcome.costUsd,
      num_turns: outcome.numTurns,
      duration_ms: outcome.durationMs,
      session_id: outcome.sessionId ?? queued.session_id,
      log_path: logPath,
    });
    this.store.addCost(item.id, outcome.costUsd);
    // The refused review gave its review back as it failed; the retry takes it again.
    if (queued.counts_review)
      this.store.updateItem(item.id, {
        // biome-ignore lint/style/noNonNullAssertion: Work items are never deleted.
        review_count: this.store.item(item.id)!.review_count + 1,
      });
    recordFallback(this.store, moved.id, {
      runId: queued.id,
      harness: harness.kind,
      reason: refusal.reason,
      resetAt: refusal.resetAt,
    });
    this.store.addMessage(
      item.id,
      "factory",
      `${agent.name} (run #${queued.id}) ${refusal.why}\n\nRun #${moved.id} retries the brief on the fallback harness ${next.kind}.`,
    );
  }

  /**
   * A run that failed at a rate or usage limit. A fresh dispatch that did no
   * work moves to the next fallback harness as a new run, which counts like
   * any run; a follow-up, a resume, or a run that worked stays in its session
   * on its harness, so the item waits for the limit to reset (limit-wait.ts).
   * The foreman hears of neither: the brief goes on.
   */
  private limited(
    queued: Run,
    agent: AgentDef,
    harness: ResolvedHarness,
    session: string | undefined,
    outcome: TurnOutcome,
    limit: RateLimit,
    logPath: string,
  ): void {
    const harnesses = [agent.harness, ...agent.fallback];
    const fresh = !session && !limit.worked;
    const next = fresh ? harnesses[harnesses.indexOf(harness) + 1] : undefined;
    // biome-ignore lint/style/noNonNullAssertion: Work items are never deleted.
    const item = this.store.item(queued.item_id)!;
    const canRun = !runsUsed(policyState(item));
    const finish = (error: string) => {
      this.store.finishRun(queued.id, {
        status: "failed",
        result: outcome.result,
        error,
        cost_usd: outcome.costUsd,
        num_turns: outcome.numTurns,
        duration_ms: outcome.durationMs,
        session_id: outcome.sessionId ?? queued.session_id,
        log_path: logPath,
      });
      this.store.addCost(item.id, outcome.costUsd);
    };
    const who = `${agent.name} (run #${queued.id})`;
    if (next && canRun) {
      this.retryOnFallback(queued, agent, harness, next, outcome, logPath, {
        reason: limit.message,
        resetAt: limit.resetAt,
        why: `hit the ${harness.kind} rate or usage limit: ${limit.message}`,
      });
      return;
    }
    if (!canRun) {
      // At the run limit nothing more starts: the foreman hears of the failure and pauses there.
      finish(outcome.error ?? "Rate or usage limit.");
      reportRun(this.store, queued, "agent_report", {
        runId: String(queued.id),
        agent: agent.name,
        status: "failed",
        error: outcome.error ?? undefined,
      });
      return;
    }
    // An attempt does not hold its item up waiting for a reset (#23): it is out.
    if (racing(this.store, queued)) {
      finish(outcome.error ?? "Rate or usage limit.");
      endAttempt(this.store, queued, {
        status: "out",
        reason:
          `it hit the ${harness.kind} rate or usage limit: ${limit.message}`.slice(
            0,
            600,
          ),
      });
      return;
    }
    // A fresh brief starts again on the agent's own harness; a session continues where it stopped.
    const pending: PendingRun = fresh
      ? {
          agent: agent.name,
          agentType: agent.type,
          harness: agent.harness.kind,
          model: agent.harness.model ?? null,
          session: null,
          input: queued.input,
          countsReview: queued.counts_review,
          limitedRun: queued.id,
        }
      : {
          agent: agent.name,
          agentType: agent.type,
          harness: harness.kind,
          model: harness.model ?? null,
          session: outcome.sessionId ?? session ?? null,
          input: `Your previous run stopped at a rate or usage limit. Continue the task where you left off.\n\nThe task was:\n\n${queued.input}`,
          countsReview: queued.counts_review,
          limitedRun: queued.id,
        };
    // The limits this brief hit before, on the harnesses it moved from.
    const earlier: FallbackOf[] = [];
    for (
      let from = fallbackOf(this.store, queued.id);
      from && earlier.length < harnesses.length;
      from = fallbackOf(this.store, from.runId)
    )
      earlier.unshift(from);
    // It resumes once the first known reset of its harnesses has passed; only with none known, after the fixed wait.
    const resets = [limit.resetAt, ...earlier.map((e) => e.resetAt)];
    const known = resets
      .filter((r): r is string => r !== null)
      .sort((a, b) => Date.parse(a) - Date.parse(b));
    finish(
      `${outcome.error} The work item waits for the limit to reset${
        earlier.length ? "; every fallback harness is limited too" : ""
      }.`,
    );
    waitForReset(this.store, this.telemetry.log, item, {
      who,
      harness: harness.kind,
      limit: {
        ...limit,
        resetAt: known[0] ?? null,
      },
      earlier: earlier.map(
        (e) =>
          `run #${e.runId} hit the ${e.harness} limit: ${e.reason}${e.resetAt ? ` (resets at ${e.resetAt})` : ""}`,
      ),
      run: pending,
    });
  }

  /**
   * The screenshots an implement run left as proof, copied out of its
   * workspace, and what the foreman is told about them.
   */
  private async proof(
    ws: Workspace,
    runId: number,
    since: number,
    log: Telemetry["log"],
  ): Promise<{ proofs: Proof[]; summary: string } | null> {
    const proofs: Proof[] = [];
    const problems: string[] = [];
    for (const repo of ws.repos) {
      try {
        await assertPlainDir(ws.root, repo.path);
        const found = await collectProof(
          repo.path,
          since,
          join(
            ws.internal,
            "evidence",
            `run-${runId}`,
            repo.slug.replace("/", "-"),
          ),
        );
        proofs.push(...found.proofs);
        problems.push(...found.problems.map((p) => `${repo.slug}: ${p}`));
      } catch (error) {
        log.warn("run.proof_failed", { repo: repo.slug, error });
        problems.push(`${repo.slug}: the proof could not be read.`);
      }
    }
    if (!proofs.length && !problems.length) return null;
    return {
      proofs,
      summary: [
        proofs.length
          ? `Proof: ${proofs.length} screenshot${proofs.length === 1 ? "" : "s"} from \`${PROOF_DIR}/\`. Nakara posts them on the PR and in the requester's thread; do not post them yourself.\n${proofs.map((p) => `- ${p.criterion}`).join("\n")}`
          : "",
        problems.length
          ? `Refused proof:\n${problems.map((p) => `- ${p}`).join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  }

  /**
   * Whether an implement run's work reached the item's PR, checked by Nakara
   * rather than taken from the report: why not, or the PR head it is on; null
   * with no PR yet, or when GitHub could not tell.
   */
  private async unpushed(
    itemId: number,
    log: Telemetry["log"],
  ): Promise<
    { notOnPr: string } | { onPr: { prUrl: string; head: PrHead } } | null
  > {
    // The foreman may have recorded the PR while the run was going.
    const prUrl = this.store.item(itemId)?.pr_url;
    if (!prUrl) return null;
    try {
      const head = await this.pr.readPrHead(prUrl);
      const unpushed = await findUnpushed(
        this.pr,
        this.definition(),
        this.config.workDir,
        itemId,
        prUrl,
        head,
        this.store.repos.attempts.picked(itemId)?.attempt ?? null,
        itemRules(this.store.item(itemId) ?? { repository_plan: null }),
      );
      return unpushed
        ? { notOnPr: unpushedRefusal(unpushed, prUrl) }
        : { onPr: { prUrl, head } };
    } catch (error) {
      log.warn("run.push_check_failed", { pr_url: prUrl, error });
      return null;
    }
  }

  /**
   * What a PICK run reads of each attempt with work (#23): its report,
   * verify, cost and its diff against the base branch, read from
   * Nakara's cache.
   */
  private async pickEntries(
    item: WorkItem,
    ws: Workspace,
    log: Telemetry["log"],
  ): Promise<PickEntry[]> {
    const runs = this.store.runs(item.id);
    const entries: PickEntry[] = [];
    for (const a of this.store.repos.attempts.of(item.id)) {
      if (a.status !== "reported" || !a.repo || !a.head) continue;
      const own = runs.filter((r) => r.attempt === a.attempt);
      const [owner = "", name = ""] = a.repo.split("/");
      const base = ws.repos.find((r) => r.slug === a.repo)?.baseBranch;
      let diff: string | null = null;
      try {
        if (!base) throw new Error(`${a.repo} is not in the workspace`);
        const read = await pushedDiff(this.config.repoCacheDir, {
          owner,
          name,
          base,
          head: a.head,
        });
        diff = `${read.files}\n\n${clip(read.diff, 40_000)}`;
      } catch (error) {
        log.warn("pick.diff_failed", { attempt: a.attempt, error });
      }
      entries.push({
        attempt: a.attempt,
        branch: a.branch,
        repo: a.repo,
        head: a.head,
        verify: verifyWords(a.verify),
        costUsd: own.reduce((sum, r) => sum + r.cost_usd, 0),
        report: own.at(-1)?.result ?? "",
        diff,
      });
    }
    return entries;
  }

  /**
   * Delete the attempts the pick did not keep (#23): their branches on
   * GitHub and their clones, homes and verify checkouts. Their runs, logs
   * and costs stay. A deletion that fails is logged; the work goes on.
   */
  private async discardLosers(
    def: Definition,
    item: WorkItem,
    log: Telemetry["log"],
  ): Promise<void> {
    const attempts = this.store.repos.attempts;
    const picked = attempts.picked(item.id);
    if (!picked) return;
    const losers = attempts
      .of(item.id)
      .filter((a) => a.status === "reported" || a.status === "out");
    if (!losers.length) return;
    const repos = def.factory.repositories.map((r) => `${r.owner}/${r.name}`);
    for (const a of losers) {
      for (const repo of a.repo ? [a.repo] : repos)
        await this.pr.deleteBranch?.(repo, a.branch).catch((error: unknown) =>
          log.warn("attempt.branch_delete_failed", {
            attempt: a.attempt,
            repo,
            error,
          }),
        );
      await removeAttempt(item.id, a.attempt, this.config).catch(
        (error: unknown) =>
          log.warn("attempt.remove_failed", { attempt: a.attempt, error }),
      );
      attempts.update(item.id, a.attempt, { status: "discarded" });
    }
  }

  /**
   * Where a Best-of-N attempt's run left its work (#23): its branch on
   * GitHub, verified on its head when the repository lists verify commands;
   * or why it is out. Null when the run was stopped meanwhile.
   */
  private async attemptEnd(
    def: Definition,
    item: WorkItem,
    queued: Run,
    agent: AgentDef,
    ws: Workspace,
    logPath: string,
    signal: AbortSignal,
    log: Telemetry["log"],
  ): Promise<AttemptEnd | null> {
    const attempt = queued.attempt
      ? this.store.repos.attempts.one(item.id, queued.attempt)
      : undefined;
    if (!attempt) return null;
    const readBranch = this.pr.readBranchHead?.bind(this.pr);
    if (!readBranch)
      return {
        status: "out",
        reason: "Nakara cannot read branches on GitHub.",
      };
    let found: { repo: string; head: string } | null = null;
    for (const repo of ws.repos) {
      try {
        const head = await readBranch(repo.slug, attempt.branch);
        if (head) {
          found = { repo: repo.slug, head };
          break;
        }
      } catch (error) {
        log.warn("attempt.branch_check_failed", { repo: repo.slug, error });
        return {
          status: "out",
          reason: `Nakara could not read its branch on ${repo.slug}: ${String(error).slice(0, 300)}`,
        };
      }
    }
    if (!found)
      return {
        status: "out",
        reason: `it pushed no branch \`${attempt.branch}\``,
      };
    const [owner = "", name = ""] = found.repo.split("/");
    // The size of the change.
    const base = ws.repos.find((r) => r.slug === found.repo)?.baseBranch;
    const diffStat = base
      ? await pushedDiff(this.config.repoCacheDir, {
          owner,
          name,
          base,
          head: found.head,
        }).then(
          (diff) => diff.stat,
          (error: unknown) => {
            log.warn("attempt.diff_failed", {
              attempt: attempt.attempt,
              error,
            });
            return null;
          },
        )
      : null;
    const plan = currentRepoVerify(this.liveDefinition(), def, { owner, name });
    if (!plan) return { status: "reported", ...found, verify: null, diffStat };
    const { config } = plan;
    const outcome = await this.verifier({
      def: plan.def,
      itemId: item.id,
      runId: queued.id,
      owner: config.owner,
      name: config.name,
      head: found.head,
      commands: config.commands,
      runner: config.runner ?? agent.runner,
      timeoutMs: config.timeoutMs,
      dirs: this.config,
      logPath: verifyLogPath(logPath),
      signal,
      attempt: attempt.attempt,
    }).catch(
      (error: unknown): Awaited<ReturnType<Verifier>> => ({
        status: "error",
        commands: [],
        reason: `Nakara error: ${String(error).slice(0, 1000)}`,
      }),
    );
    if (signal.aborted) return null;
    log.info("verify.done", {
      status: outcome.status,
      failed: outcome.failed,
      reason: outcome.reason,
      attempt: attempt.attempt,
    });
    return {
      status: "reported",
      ...found,
      diffStat,
      verify: {
        ...outcome,
        repo: found.repo,
        head: found.head,
        runId: queued.id,
      },
    };
  }

  /**
   * Run the PR repository's verify commands on the PR head; null when it
   * lists none, or when the run was stopped meanwhile. The full output goes
   * beside the run's log.
   */
  private async verify(
    def: Definition,
    itemId: number,
    runId: number,
    agent: Pick<AgentDef, "runner">,
    onPr: { prUrl: string; head: PrHead },
    logPath: string,
    signal: AbortSignal,
    log: Telemetry["log"],
  ): Promise<VerifyResult | null> {
    const plan = currentVerify(this.liveDefinition(), def, onPr.prUrl);
    // Without verify, a result from when the repository had it holds nothing back.
    if (!plan) {
      if (latestVerify(this.store, itemId)) clearVerify(this.store, itemId);
      return null;
    }
    const { config } = plan;
    const started = Date.now();
    const onCi = config.onCi
      ? await verifyOnCi(this.ci, onPr.prUrl, config.timeoutMs, signal)
      : null;
    if (onCi && !onCi.answered && !signal.aborted)
      log.warn("verify.ci_unanswered", { reason: onCi.reason });
    const outcome = onCi?.answered
      ? onCi.outcome
      : signal.aborted
        ? null
        : await this.verifier({
            def: plan.def,
            itemId,
            runId,
            owner: config.owner,
            name: config.name,
            head: onPr.head.sha,
            commands: config.commands,
            runner: config.runner ?? agent.runner,
            timeoutMs: config.timeoutMs,
            dirs: this.config,
            logPath: verifyLogPath(logPath),
            signal,
          }).catch(
            (error: unknown): Awaited<ReturnType<Verifier>> => ({
              status: "error",
              commands: [],
              reason: `Nakara error: ${String(error).slice(0, 1000)}`,
            }),
          );
    // A stopped run or a shutdown cut the verify short: it decides nothing.
    if (signal.aborted || !outcome) {
      log.info("verify.interrupted", {});
      return null;
    }
    log.info("verify.done", {
      status: outcome.status,
      source: outcome.source,
      failed: outcome.failed,
      reason: outcome.reason,
      duration_ms: Date.now() - started,
    });
    return {
      ...outcome,
      prUrl: onPr.prUrl,
      head: onPr.head.sha,
      repo: `${config.owner}/${config.name}`,
      runId,
    };
  }
}
