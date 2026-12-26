import {
  readFactoryFile,
  type RepositoryRulesEdit,
} from "../definition/write.ts";
import { RulesChecks } from "./rules-check.ts";
import type { Config } from "../config.ts";
import { dailyBudgetHeld } from "./daily-budget.ts";
import type { DailyBudgetHold } from "../domain/policy.ts";
import type {
  FactoryRecord,
  ScheduledRun,
  ScheduledTurn,
  Store,
  WorkItem,
} from "../db.ts";
import {
  factoryRepositories,
  type Definition,
  type LoadResult,
} from "../definition/load.ts";
import type { Action } from "../domain/policy.ts";
import { scheduledWork } from "../intake/schedule.ts";
import type { RecordedAction } from "../mcp/types.ts";
import { checkAgentToken, type Gh, runGh } from "../runner/agent-token.ts";
import type { RepoProbe } from "../runner/repos.ts";
import { quietTelemetry, type Telemetry } from "../telemetry/metrics.ts";
import {
  DefinitionService,
  type DefinitionWrite,
} from "./definition-service.ts";
import { ActionApplier, ghIO } from "./action-applier.ts";
import { AgentRunner } from "./agent-runner.ts";
import {
  ConversationRunner,
  stopConversationTurn,
} from "./conversation-runner.ts";
import { ConversationService } from "./conversations.ts";
import { ForemanRunner } from "./foreman-runner.ts";
import { appliedDir } from "./freed-ids.ts";
import { HumanInput } from "./human-input.ts";
import { waitForReset } from "./limit-wait.ts";
import { migrateOldLayout } from "./migrate-layout.ts";
import { failRun, RunControl, recoverOrphanedRuns } from "./run-support.ts";
import { VERIFY_DUE } from "./verify.ts";
import { Scheduler } from "./scheduler.ts";

export type { DefinitionWrite };

/**
 * What the factories of a FactoryRegistry share: the runs in flight, and the
 * one scheduler with its concurrency limit. Items are dispatched to their own
 * factory's orchestrator.
 */
export interface SharedRuntime {
  control: RunControl;
  scheduler: Scheduler;
  /** The orchestrator of the item's factory. */
  owner(itemId: number): Factory | undefined;
  /** The other factory whose applied definition claims the `owner/name` repository. */
  repoOwner(repo: string, claimant: Factory): Factory | undefined;
  /** Every factory with its repositories, that a linked offer may name (#148). */
  factories(): { slug: string; repositories: string[] }[];
}

/**
 * The orchestrator's facade for web/ and intake/: one object that composes the
 * definition, scheduling, runner, action and human-input services. All durable
 * state lives in SQLite, so a restart resumes from pending events and queued runs.
 *
 * Standalone, it schedules every item itself. In a FactoryRegistry it is one
 * factory's orchestrator: it loads that factory's definition, creates work in
 * that factory, and shares the registry's scheduler; an operator action on an
 * item of another factory is passed to that factory's orchestrator.
 */
export class Factory {
  /** The applied definition, its edits, and its repository checks. */
  readonly definitions: DefinitionService;
  /** The aborts, operator stops and shutdown state of the runs in flight. */
  private readonly control: RunControl;
  private readonly foreman: ForemanRunner;
  private readonly conversations: ConversationRunner;
  private readonly agents: AgentRunner;
  private readonly actions: ActionApplier;
  private readonly scheduler: Scheduler;
  private readonly human: HumanInput;
  /** Looks for the rules of its repositories; none when standalone. */
  readonly rules: RulesChecks | undefined;

  readonly store: Store;
  /** In a registry, definitionDir is this factory's definition directory. */
  readonly config: Config;
  /** The registered factory this orchestrator runs; none when standalone. */
  readonly record: FactoryRecord | undefined;
  private readonly runtime: SharedRuntime | undefined;
  /** Where the orchestrator and intake log and count; silent by default. */
  readonly telemetry: Telemetry;

  constructor(
    store: Store,
    config: Config,
    telemetry: Telemetry = quietTelemetry(),
    options: { record?: FactoryRecord; runtime?: SharedRuntime } = {},
  ) {
    this.store = store;
    this.config = config;
    this.telemetry = telemetry;
    this.record = options.record;
    this.runtime = options.runtime;
    this.control = options.runtime?.control ?? new RunControl();
    // A write reloads through Factory.reloadDefinition, so a replacement of it
    // (as the smoke server's fixture overrides) applies to saves too.
    this.definitions = new DefinitionService(
      store,
      config,
      () => this.reloadDefinition(),
      (repo) => this.runtime?.repoOwner(repo, this)?.record?.name,
      {
        managed: () => this.record?.definition_mode === "managed",
        failed: (error) =>
          telemetry.log.warn("definition.commit_failed", { error }),
      },
      {
        key: `reach:${options.record?.id ?? "default"}`,
        // Only beside a database that outlives a restart, where the copy is wanted.
        appliedDir:
          options.record && store.db.location() !== null
            ? appliedDir(config.dataDir, options.record.id)
            : undefined,
      },
      (repo) =>
        options.record
          ? store.repos.factories.activeItemsFor(options.record.id, repo)
          : 0,
    );
    // The runners read the definition through the Factory, so assigning
    // factory.definition (as tests do) applies to them.
    this.actions = new ActionApplier(
      store,
      config,
      () => this.def(),
      // Its writes on GitHub run with this factory's agent token.
      ghIO(options.record?.slug),
      telemetry.log,
      this.control,
    );
    this.foreman = new ForemanRunner(
      store,
      config,
      this.control,
      {
        definition: () => this.def(),
        pause: (item, reason) => this.actions.pause(item, reason),
        slug: options.record?.slug,
        refreshVerify: (itemId) => this.actions.refreshVerify(itemId),
      },
      telemetry,
    );
    this.conversations = new ConversationRunner(
      store,
      config,
      this.control,
      {
        definition: () => this.def(),
        slug: options.record?.slug,
        factories: () => this.runtime?.factories() ?? [],
      },
      telemetry,
    );
    this.agents = new AgentRunner(
      store,
      config,
      this.control,
      () => this.def(),
      telemetry,
      undefined,
      undefined,
      options.record?.slug,
    );
    // Work starts and re-pumps through the Factory, so replacing pump (as
    // tests and the smoke server do) applies to the scheduler and to input.
    this.scheduler =
      options.runtime?.scheduler ??
      new Scheduler(
        store,
        config,
        this.control,
        {
          ready: () => this.canStart,
          pump: () => this.pump(),
          foremanTurn: (itemId) => this.foremanTurn(itemId),
          agentRun: (run) => this.agentRun(run),
          conversations: {
            ready: () => this.canStart,
            turn: (turn) => this.conversationTurn(turn),
          },
        },
        telemetry.log,
      );
    this.rules =
      options.record &&
      new RulesChecks(
        store,
        config,
        options.record.id,
        {
          definition: () => this.definition,
          held: () => this.holdReason,
          rules: async () =>
            (await readFactoryFile(config.definitionDir))?.rules ?? null,
          save: (rules) => this.saveRules(rules),
        },
        telemetry,
      );
    this.human = new HumanInput(
      store,
      config,
      this.control,
      this.actions,
      {
        definition: () => this.definition,
        pump: () => void this.pump(),
      },
      telemetry,
    );
  }

  /** The applied definition; undefined until a valid one loads. */
  get definition(): Definition | undefined {
    return this.definitions.definition;
  }
  set definition(definition: Definition | undefined) {
    this.definitions.definition = definition;
  }

  get definitionProblems(): DefinitionService["definitionProblems"] {
    return this.definitions.definitionProblems;
  }

  /** Clones or fetches one repository; replaced in tests to stay offline. */
  get probeRepository(): RepoProbe {
    return this.definitions.probeRepository;
  }
  set probeRepository(probe: RepoProbe) {
    this.definitions.probeRepository = probe;
  }

  // ---------- definition (delegated to DefinitionService) ----------

  /** Load the definition from disk without applying it. */
  validateDefinition(): Promise<LoadResult> {
    return this.definitions.validateDefinition();
  }

  saveAgent(
    ...args: Parameters<DefinitionService["saveAgent"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.saveAgent(...args);
  }

  createAgent(
    ...args: Parameters<DefinitionService["createAgent"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.createAgent(...args);
  }

  deleteAgent(
    ...args: Parameters<DefinitionService["deleteAgent"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.deleteAgent(...args);
  }

  saveAutomation(
    ...args: Parameters<DefinitionService["saveAutomation"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.saveAutomation(...args);
  }

  saveConnector(
    ...args: Parameters<DefinitionService["saveConnector"]>
  ): ReturnType<DefinitionService["saveConnector"]> {
    return this.definitions.saveConnector(...args);
  }

  saveFactory(
    ...args: Parameters<DefinitionService["saveFactory"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.saveFactory(...args);
  }

  createAutomation(
    ...args: Parameters<DefinitionService["createAutomation"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.createAutomation(...args);
  }

  deleteAutomation(
    ...args: Parameters<DefinitionService["deleteAutomation"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.deleteAutomation(...args);
  }

  saveLearning(
    ...args: Parameters<DefinitionService["saveLearning"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.saveLearning(...args);
  }

  changeLearnings(
    ...args: Parameters<DefinitionService["changeLearnings"]>
  ): Promise<DefinitionWrite> {
    return this.definitions.changeLearnings(...args);
  }

  /**
   * Run now: create the work item the automation's schedule would, with source
   * manual. Refused for a disabled automation, as New work refuses it, and for
   * an automation without a schedule: its event supplies the request, so the
   * operator starts it from New work instead.
   */
  runAutomation(
    name: string,
    requester: string,
    now = new Date(),
  ):
    | { ok: true; item: WorkItem }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    if (!this.definition)
      return {
        ok: false,
        code: "policy",
        reason: "No valid factory definition is loaded.",
      };
    const automation = this.definition.automations.find((a) => a.name === name);
    if (!automation)
      return { ok: false, code: "not_found", reason: "Automation not found" };
    if (!automation.frontmatter.enabled)
      return {
        ok: false,
        code: "policy",
        reason: `${name} is not an enabled automation.`,
      };
    const schedule = automation.frontmatter.triggers.find(
      (t) => t.provider === "schedule" && t.event === "cron_fired",
    )?.schedule;
    if (!schedule)
      return {
        ok: false,
        code: "policy",
        reason: `${name} has no schedule; start it from New work with its request.`,
      };
    return {
      ok: true,
      item: this.createWorkItem({
        ...scheduledWork(automation, schedule, now),
        requester,
        source: "manual",
        repo: null,
        automation: automation.name,
      }),
    };
  }

  reloadDefinition(): Promise<LoadResult> {
    return this.definitions.reloadDefinition();
  }

  /** Wider reach a reload waits on; see DefinitionService.pendingReach. */
  pendingReach(): string[] | null {
    return this.definitions.pendingReach();
  }

  /** Approve the wider reach; a repository it adds is checked for its rules. */
  approveReach(): Promise<LoadResult> | null {
    const repos = () =>
      this.definition ? factoryRepositories(this.definition) : [];
    const before = new Set(repos());
    const approved = this.definitions.approveReach();
    return (
      approved &&
      approved.then((result) => {
        if (result.ok && repos().some((r) => !before.has(r)))
          this.rules?.start();
        return result;
      })
    );
  }

  rejectReach(): boolean {
    return this.definitions.rejectReach();
  }

  /** Runs `gh` for the agent token check; replaced in tests to stay offline. */
  agentTokenGh: Gh = runGh;

  /**
   * Clone or fetch every factory repository (see
   * DefinitionService.checkRepositories), then check that the factory's agent
   * token can push to them.
   */
  async checkRepositories(): Promise<void> {
    await this.definitions.checkRepositories();
    if (this.definition)
      await checkAgentToken(
        this.store,
        this.record?.slug,
        this.definition,
        this.agentTokenGh,
      ).catch((error) =>
        this.telemetry.log.warn("agent_token.check_failed", { error }),
      );
  }

  /** Write Repository Rules a rules check proposed; why it was refused, or null. */
  private async saveRules(
    rules: RepositoryRulesEdit[],
  ): Promise<string | null> {
    const file = await readFactoryFile(this.config.definitionDir);
    if (!file) return "factory.yaml cannot be read.";
    const saved = await this.definitions.saveFactory(
      { repositories: { rules } },
      file.revision,
    );
    if (!saved.ok)
      return saved.code === "conflict"
        ? saved.message
        : saved.errors.map((e) => e.message).join(" ");
    if (saved.reload?.ok) void this.checkRepositories();
    return null;
  }

  private def(): Definition {
    if (!this.definition)
      throw new Error("No valid factory definition is loaded.");
    return this.definition;
  }

  // ---------- lifecycle ----------

  /**
   * Load the definition and start scheduling. In a registry this only loads
   * the definition: the registry recovers orphaned runs and starts the
   * shared scheduler once for every factory.
   */
  async start(): Promise<void> {
    await this.reloadDefinition();
    if (this.record) this.store.repos.rules.endInterrupted(this.record.id);
    // A due verify a restart cut short starts again, with this definition.
    for (const key of this.store.repos.kv.kvKeys(VERIFY_DUE)) {
      const itemId = Number(key.slice(VERIFY_DUE.length));
      if (this.owner(itemId) === this) this.startDueVerify(itemId);
    }
    if (this.runtime) return;
    await migrateOldLayout(
      this.store,
      this.config,
      () => this.definition,
      this.telemetry,
    );
    await recoverOrphanedRuns(this.store, this.telemetry, this.config);
    this.scheduler.start();
  }

  /**
   * Graceful shutdown: start no new foreman turn or agent run, and give the
   * ones in flight up to `ms` to finish. Whatever still runs then is
   * interrupted, and the next start resumes it. Resolves once nothing runs.
   */
  async drain(ms: number): Promise<void> {
    // No title run starts once the drain begins, even for an answer that
    // ends during it; those in flight stop now (#183).
    this.abortConversationTitles();
    await this.scheduler.drain(ms);
    await this.stopConversationTitles();
  }

  /** Interrupt every run in flight now; a second shutdown signal skips the rest of the drain. */
  interrupt(): void {
    this.abortConversationTitles();
    this.scheduler.interrupt();
  }

  /** Admit no new title run and abort those in flight (#183). */
  abortConversationTitles(): void {
    this.conversations.abortTitles();
  }

  /** The title runs of this factory's Conversations, settled (#183). */
  conversationTitles(): Promise<void> {
    return this.conversations.titlesSettled();
  }

  /** Stop this factory's title runs and rules check for a shutdown, and wait for them to settle. */
  async stopConversationTitles(): Promise<void> {
    await Promise.all([this.conversations.stopTitles(), this.rules?.stop()]);
  }

  /** The number of foreman turns and agent runs in flight. */
  get inFlightCount(): number {
    return this.scheduler.inFlightCount;
  }

  /** When the Operator paused this factory; null while it runs, and always when standalone. */
  get pausedAt(): string | null {
    return this.record
      ? this.store.repos.factorySettings.pausedAt(this.record.id)
      : null;
  }

  /** The clock the Daily Budget reads; replaced in tests. */
  now: () => Date = () => new Date();

  /** The factory's Daily Budget holds its new Runs; null while it does not, and always when standalone. */
  get dailyBudgetHold(): DailyBudgetHold | null {
    return this.record
      ? dailyBudgetHeld(this.store, this.record.id, this.now())
      : null;
  }

  /** Why the factory starts no new Run now, in words for the Operator; null when it may. */
  get holdReason(): string | null {
    const name = this.record?.name ?? "The factory";
    if (!this.definition) return `${name} has no valid definition loaded`;
    if (this.pausedAt) return `${name} is paused`;
    const hold = this.dailyBudgetHold;
    if (hold)
      return `${name} has spent its Daily Budget ($${hold.spentUsd.toFixed(2)} of $${hold.capUsd.toFixed(2)}) until ${hold.resetsAt}`;
    return null;
  }

  /**
   * Its work may start: a valid definition is loaded, the factory is not
   * paused, and its Daily Budget does not hold it.
   */
  get canStart(): boolean {
    return (
      Boolean(this.definition) &&
      this.pausedAt === null &&
      this.dailyBudgetHold === null
    );
  }

  /**
   * Pause or resume the factory (ADR-0006): while paused its Work Items start
   * no Foreman Turn or Agent Run, runs already running finish, and intake still
   * creates items. Resuming pumps, so the waiting work starts now. Returns when
   * it was paused, null when it runs; undefined when standalone.
   */
  setPaused(paused: boolean): string | null | undefined {
    if (!this.record) return undefined;
    const pausedAt = this.store.repos.factorySettings.setPaused(
      this.record.id,
      paused,
    );
    if (!paused) void this.pump();
    return pausedAt;
  }

  /** Start whatever can start; see Scheduler.pump. Replaced in tests and the smoke server. */
  pump(): Promise<void> {
    return this.scheduler.pump();
  }

  // ---------- intake & human input ----------

  /**
   * Create a work item in this factory (the first factory when standalone) and
   * wake the foreman. An item created by an Automation keeps a copy of its
   * instructions and display name (ADR-0006), so deleting, editing or
   * recreating the Automation leaves the item's request alone.
   */
  createWorkItem(
    input: Omit<
      Parameters<Store["createItem"]>[0],
      "automationInstructions" | "automationDisplayName"
    >,
    /** The Conversation's transcript, for a Work Item made from one (#180). */
    received: { conversation?: string } = {},
  ): WorkItem {
    const automation = input.automation
      ? this.definition?.automations.find((a) => a.name === input.automation)
      : undefined;
    const item = this.store.createItem({
      ...input,
      automationInstructions: automation?.instructions ?? null,
      automationDisplayName: automation?.frontmatter.displayName ?? null,
      factoryId: input.factoryId ?? this.record?.id,
    });
    this.store.addEvent(item.id, "work_received", {
      automation: input.automation ?? undefined,
      conversation: received.conversation,
    });
    void this.pump();
    return item;
  }

  /** The orchestrator of the item's factory: this one, unless a registry owns the item elsewhere. */
  private owner(itemId: number | undefined): Factory {
    return (itemId !== undefined && this.runtime?.owner(itemId)) || this;
  }

  /** Approve or reject a spec, or answer a question; see HumanInput. */
  answerApproval(
    approvalId: number,
    decision: Parameters<HumanInput["answerApproval"]>[1],
  ): void {
    this.owner(this.store.approval(approvalId)?.item_id).human.answerApproval(
      approvalId,
      decision,
    );
  }

  sendMessage(
    itemId: number,
    message: string,
    options?: Parameters<HumanInput["sendMessage"]>[2],
  ): void {
    this.owner(itemId).human.sendMessage(itemId, message, options);
  }

  followUp(runId: number, message: string) {
    return this.owner(this.store.runById(runId)?.item_id).human.followUp(
      runId,
      message,
    );
  }

  /** Stop a Run of either kind; a Work Item's goes through its own factory. */
  /** What this process's Conversation Turns are writing right now. */
  get conversationLive() {
    return this.control.live;
  }

  stopRun(runId: number) {
    const turn = this.store.repos.runs.conversationTurn(runId);
    if (turn) return stopConversationTurn(this.store, this.control, turn);
    return this.owner(this.store.runById(runId)?.item_id).human.stopRun(runId);
  }

  retry(itemId: number) {
    return this.owner(itemId).human.retry(itemId);
  }

  raiseBudget(
    itemId: number,
    raise?: Parameters<HumanInput["raiseBudget"]>[1],
  ) {
    return this.owner(itemId).human.raiseBudget(itemId, raise);
  }

  raiseReviewLimit(itemId: number) {
    return this.owner(itemId).human.raiseReviewLimit(itemId);
  }

  raiseRunLimit(itemId: number) {
    return this.owner(itemId).human.raiseRunLimit(itemId);
  }

  isReverifying(itemId: number) {
    return this.owner(itemId).agents.isReverifying(itemId);
  }

  /** The Operator re-runs the item's verify now (#91); the foreman hears the result. */
  reverify(itemId: number) {
    const owner = this.owner(itemId);
    const result = owner.agents.reverify(itemId);
    if (result.ok)
      void result.done.then(
        () => owner.pump(),
        () => {},
      );
    return result;
  }

  cancel(itemId: number): Promise<void> {
    return this.owner(itemId).human.cancel(itemId);
  }

  // ---------- foreman ----------

  /** Run one foreman turn for an item of this factory; the scheduler starts it. */
  async foremanTurn(itemId: number): Promise<void> {
    // A crash marks only these handled, so the turn is not retried in a loop.
    const eventIds = this.store.pendingEvents(itemId).map((e) => e.id);
    try {
      await this.foremanTurnOnce(itemId);
    } catch (error) {
      const message = this.failCrashed(itemId, "foreman", error);
      this.store.markEventsProcessed(eventIds);
      const item = this.store.item(itemId);
      if (item)
        this.actions.pause(
          item,
          `The foreman turn crashed: ${message}. Send a message to retry.`,
        );
    }
  }

  private async foremanTurnOnce(itemId: number): Promise<void> {
    const turn = await this.foreman.run(itemId);
    if (!turn) return;
    // What Policy refused, for the mentions this turn routes (#150).
    const refused: { action: Action; reason: string }[] = turn.recorded
      .filter((r) => !r.accepted && r.reason)
      .map((r) => ({ action: r.action, reason: r.reason ?? "" }));
    const accepted = await this.actions.applyActions(
      itemId,
      turn.recorded,
      (action, reason) => refused.push({ action, reason }),
    );
    if (!turn.limit && turn.failure === undefined)
      this.reportMentions(itemId, turn.eventIds, accepted, refused);
    // A turn a limit refused before it decided anything handles its events
    // again once the limit resets; the foreman's session stays on its harness.
    if (!turn.limit || turn.recorded.length)
      this.store.markEventsProcessed(turn.eventIds);

    // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
    const fresh = this.store.item(itemId)!;
    if (turn.limit)
      return waitForReset(this.store, this.telemetry.log, fresh, {
        who: `The foreman (run #${turn.limit.runId})`,
        harness: turn.limit.harness,
        limit: turn.limit.limit,
        foreman: true,
      });
    if (turn.failure !== undefined)
      return this.actions.pause(
        fresh,
        `The foreman turn failed: ${turn.failure}. Send a message to retry.`,
      );
    this.startDueVerify(itemId);
    this.checkStalled(fresh, accepted);
  }

  /** Verify a recorded PR's head that nothing verified yet (#98); pump when it ends. */
  private startDueVerify(itemId: number): void {
    const owner = this.owner(itemId);
    const done = owner.agents.verifyDue(itemId);
    if (done)
      void done.then(
        () => owner.pump(),
        () => {},
      );
  }

  /**
   * Say in the thread how each agent the Operator mentioned was routed
   * (#150): the action Policy allowed, with the item's runs and spend now;
   * or why Policy refused it; or that the Foreman did not route it.
   */
  private reportMentions(
    itemId: number,
    eventIds: readonly number[],
    applied: readonly Action[],
    refused: readonly { action: Action; reason: string }[],
  ): void {
    const handled = new Set(eventIds);
    const mentioned = this.store
      .events(itemId)
      .filter((e) => handled.has(e.id) && e.kind === "operator_mention")
      .map((e) => (JSON.parse(e.payload) as { agent: string }).agent);
    const item = this.store.item(itemId);
    if (!item) return;
    const toAgent = (agent: string) => (action: Action) =>
      (action.type === "dispatch_agent" || action.type === "follow_up") &&
      action.agent === agent;
    for (const agent of new Set(mentioned)) {
      const routed = applied.find(toAgent(agent));
      const refusal = refused.find((r) => toAgent(agent)(r.action));
      if (routed)
        this.store.addMessage(
          itemId,
          "factory",
          `Routed to @${agent}: ${routed.type === "follow_up" ? "a follow-up in its session" : "a new run"}. Policy allows it: run ${item.run_count} of ${item.max_runs}, $${item.cost_usd.toFixed(2)} of $${item.budget_usd.toFixed(2)}.`,
          {
            routed: {
              agent,
              action: routed.type,
              runs: { used: item.run_count, max: item.max_runs },
              budget: { usedUsd: item.cost_usd, limitUsd: item.budget_usd },
            },
          },
        );
      else if (refusal)
        this.store.addMessage(
          itemId,
          "factory",
          `Policy refused routing to @${agent}: ${refusal.reason}`,
        );
      else
        this.store.addMessage(
          itemId,
          "factory",
          `The Foreman did not route your mention to @${agent}.`,
        );
    }
  }

  /** Re-check every action against the current state and apply it; see ActionApplier. */
  private applyActions(
    itemId: number,
    recorded: RecordedAction[],
  ): Promise<Action[]> {
    return this.actions.applyActions(itemId, recorded);
  }

  /** Nothing in motion and nobody asked: surface the item; see ActionApplier. */
  private checkStalled(item: WorkItem, applied: Action[]): void {
    this.actions.checkStalled(item, applied);
  }

  // ---------- conversations ----------

  /**
   * A conversation Automation fired (#151): start a Conversation in this
   * factory where the Foreman posts first, read-only, and offers a Work Item
   * if one is needed. Nakara's first message says what fired.
   */
  startConversation(title: string, body: string) {
    const factoryId =
      this.record?.id ?? this.store.repos.factories.defaultFactory().id;
    return new ConversationService(this.store, {
      foreman: () => {
        const foreman = this.definition?.foreman;
        return foreman
          ? {
              agent: foreman.name,
              harness: foreman.harness.kind,
              model: foreman.harness.model ?? null,
            }
          : undefined;
      },
      hold: () => this.holdReason,
      pump: () => void this.pump(),
    }).fired(factoryId, title, body);
  }

  /** Run one queued Conversation Turn of this factory; the scheduler starts it. */
  conversationTurn(turn: ScheduledTurn): Promise<void> {
    return this.conversations.run(turn);
  }

  // ---------- agents ----------

  /** Run one queued agent run of an item of this factory; the scheduler starts it. */
  agentRun(scheduled: ScheduledRun): Promise<void> {
    return this.agents.run(scheduled).catch((error: unknown) => {
      this.failCrashed(scheduled.item_id, "agent", error, scheduled.id);
    });
  }

  /**
   * A run whose code threw would stay running and hold its slot, and the
   * rejection would end the process: fail it, tell the foreman, return why.
   */
  private failCrashed(
    itemId: number,
    role: "foreman" | "agent",
    error: unknown,
    runId?: number,
  ): string {
    const message = `Nakara error: ${String(error).slice(0, 1500)}`;
    this.telemetry.log.error("run.crashed", {
      item_id: itemId,
      run_id: runId,
      role,
      error,
    });
    const stuck = this.store
      .runs(itemId)
      .filter(
        (r) =>
          r.role === role &&
          (runId === undefined || r.id === runId) &&
          (r.status === "running" || r.status === "queued"),
      );
    for (const run of stuck) failRun(this.store, this.control, run, message);
    return message;
  }
}
