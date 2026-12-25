import type { Config } from "../config.ts";
import { policyState, type Run, type Store, type WorkItem } from "../db.ts";
import { type Definition, hasSpecAgent } from "../definition/load.ts";
import { parseMentions } from "../domain/mentions.ts";
import {
  checkRetry,
  decideSpec,
  raiseBudget,
  raiseReviewLimit,
  raiseRunLimit,
  mentionRefused,
  runLimitReached,
} from "../domain/policy.ts";
import { removeWorkspace } from "../runner/workspace.ts";
import type { ActionApplier } from "./action-applier.ts";
import { checkFollowUp } from "./follow-up.ts";
import { policyFor } from "./pull-request-gate.ts";
import { limitWait, resumeLimited } from "./limit-wait.ts";
import { releaseUnrunVerify } from "./verify.ts";
import { quietTelemetry, type Telemetry } from "../telemetry/metrics.ts";
import {
  type RunControl,
  recordRunEnd,
  reportStopped,
  STOPPED,
  stopItemRuns,
} from "./run-support.ts";

/**
 * Applies what the operator does to work items and runs: approvals, messages,
 * follow-ups, stops, retries, budget raises and cancellation.
 */
export class HumanInput {
  private readonly store: Store;
  private readonly config: Config;
  private readonly control: RunControl;
  private readonly actions: ActionApplier;
  /** The applied definition, if one is loaded. */
  private readonly definition: () => Definition | undefined;
  /** Start what the change allows; Factory.pump, which tests replace. */
  private readonly pump: () => void;
  private readonly telemetry: Telemetry;

  constructor(
    store: Store,
    config: Config,
    control: RunControl,
    actions: ActionApplier,
    hooks: {
      definition: () => Definition | undefined;
      pump: () => void;
    },
    telemetry: Telemetry = quietTelemetry(),
  ) {
    this.store = store;
    this.config = config;
    this.control = control;
    this.actions = actions;
    this.definition = hooks.definition;
    this.pump = hooks.pump;
    this.telemetry = telemetry;
  }

  /** Approve or reject a spec, or answer a question, and wake the foreman. */
  answerApproval(
    approvalId: number,
    decision: {
      approved?: boolean;
      answer: string;
      /** The MCP token the answer came through (#242), shown on its message. */
      via?: string;
    },
  ): void {
    const approval = this.store.approval(approvalId);
    if (approval?.status !== "pending")
      throw new Error("This request is no longer pending.");
    // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
    const item = this.store.item(approval.item_id)!;
    if (item.stage === "complete" || item.stage === "cancelled")
      throw new Error("The work item is closed.");
    this.store.transaction(() => {
      if (approval.kind === "spec") {
        const approved = decision.approved === true;
        this.store.resolveApproval(
          approvalId,
          approved ? "approved" : "rejected",
          decision.answer || null,
        );
        this.store.applyPolicyState(
          item.id,
          decideSpec(policyState(item), approved),
        );
        this.store.addEvent(item.id, "human_reply", {
          kind: "spec",
          approved: String(approved),
          refUrl: approval.ref_url ?? undefined,
          answer: decision.answer || undefined,
        });
      } else {
        this.store.resolveApproval(approvalId, "answered", decision.answer);
        this.store.updateItem(item.id, { status: "active" });
        releaseUnrunVerify(this.store, item.id, item.status === "paused");
        this.store.addEvent(item.id, "human_reply", {
          kind: "question",
          prompt: approval.prompt,
          answer: decision.answer,
        });
      }
      this.store.addMessage(
        item.id,
        "human",
        decision.answer ||
          (decision.approved ? "Approved." : "Changes requested."),
        decision.via ? { via: decision.via } : undefined,
      );
    });
    this.pump();
  }

  /**
   * Add the operator's message to the conversation and wake the foreman.
   * An `@agent` of this factory wakes it with an operator_mention Event, to
   * route to that agent (#150), unless Policy would refuse the agent now:
   * then a note says why and nothing starts. A name that is no agent here,
   * or another factory's, gets a note and starts nothing either; but not in
   * a reply from Slack or Telegram, where people tag each other: there such a
   * name is no mention, and the message reaches the Foreman.
   */
  sendMessage(
    itemId: number,
    message: string,
    /** `chat`: a reply from Slack or Telegram. */
    options: { via?: "nakara" | "chat" } = {},
  ): void {
    const item = this.store.item(itemId);
    if (!item || item.stage === "complete" || item.stage === "cancelled")
      throw new Error("The work item is closed.");
    const routed = this.mentions(item, message, options.via === "chat");
    if (routed) {
      this.store.transaction(() => {
        this.store.addMessage(itemId, "human", message);
        for (const note of routed.notes)
          this.store.addMessage(itemId, "factory", note);
        for (const agent of routed.agents) {
          // Its latest session on this item, which a follow_up continues.
          const ran = this.store
            .runs(itemId)
            .findLast((r) => r.agent === agent && r.session_id);
          this.store.addEvent(itemId, "operator_mention", {
            agent,
            message,
            ...(ran && { runId: ran.id }),
          });
        }
        if (routed.agents.length && item.status === "waiting_human")
          this.store.updateItem(itemId, { status: "active" });
      });
      if (routed.agents.length) this.pump();
      return;
    }
    // A message ends a wait for a rate or usage limit: the held runs start now.
    resumeLimited(
      this.store,
      this.telemetry.log,
      itemId,
      "The operator resumed the work item before the limit reset.",
    );
    this.store.transaction(() => {
      this.store.addMessage(itemId, "human", message);
      if (item.status === "paused" || item.status === "waiting_human")
        this.store.updateItem(itemId, { status: "active" });
      // The Operator decided how to go on after a verify that could not run.
      releaseUnrunVerify(this.store, itemId, item.status === "paused");
      this.store.addEvent(itemId, "human_message", { message });
    });
    this.pump();
  }

  /**
   * The mentions in a message (#150): the agents to route to, and the notes
   * for the names that start nothing. Undefined when it mentions no agent
   * and no unknown name, or only the Foreman: a plain message.
   */
  private mentions(
    item: WorkItem,
    message: string,
    /** A chat app's reply: only this factory's agents are mentions. */
    chat = false,
  ): { agents: string[]; notes: string[] } | undefined {
    const def = this.definition();
    // Without agents to name (no definition), a message is a message.
    if (!def?.agents) return undefined;
    const agents = [...def.agents.values()];
    const slug =
      this.store.repos.factories.factoryById(item.factory_id)?.slug ?? "";
    const parsed = parseMentions(message, {
      factories: this.store.repos.factories
        .factories()
        .map((f) => f.slug)
        .filter((other) => other !== slug),
      agents: agents.map((a) => a.name),
    });
    const found = chat ? { ...parsed, unknown: [], factories: [] } : parsed;
    const named = found.agents.filter(
      (name) => agents.find((a) => a.name === name)?.type !== "FOREMAN",
    );
    if (!named.length && !found.unknown.length && !found.factories.length)
      return undefined;
    const notes: string[] = [];
    const others = agents
      .filter((a) => a.type !== "FOREMAN" && a.type !== "REFLECT")
      .map((a) => `@${a.name}`);
    for (const name of found.unknown)
      notes.push(
        `There is no agent named @${name} in ${slug}. Agents here: ${others.join(", ") || "none"}.`,
      );
    for (const name of found.factories)
      notes.push(
        `Agents of other factories don't answer here. Ask @${name} from Home or a conversation.`,
      );
    const state = {
      ...policyFor(this.store, item),
      specAgent: hasSpecAgent(def),
    };
    const routed: string[] = [];
    for (const name of named) {
      const type = agents.find((a) => a.name === name)?.type ?? "CUSTOM";
      const refused = mentionRefused(state, type);
      if (refused) notes.push(`@${name} can't run now: ${refused}`);
      else routed.push(name);
    }
    return { agents: routed, notes };
  }

  /** Queue a human follow-up into an agent run's session through the foreman's follow_up path. */
  followUp(
    runId: number,
    message: string,
  ):
    | { ok: true; run: Run }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    const run = this.store.runById(runId);
    if (!run) return { ok: false, code: "not_found", reason: "Run not found." };
    const agent = this.definition()?.agents.get(run.agent);
    const verdict = checkFollowUp(this.store, run, agent?.type);
    if (!verdict.ok || !agent)
      return {
        ok: false,
        code: "policy",
        reason: verdict.ok
          ? "No valid factory definition is loaded."
          : verdict.reason,
      };
    // biome-ignore lint/style/noNonNullAssertion: A run always belongs to an existing work item.
    const item = this.store.item(run.item_id)!;
    const queued = this.store.transaction(() => {
      this.store.applyPolicyState(item.id, verdict.next);
      this.actions.effect(item, {
        type: "follow_up",
        agent: agent.name,
        agentType: agent.type,
        message,
      });
      this.store.addMessage(
        item.id,
        "human",
        `Follow-up to ${agent.name}:\n\n${message}`,
      );
      // biome-ignore lint/style/noNonNullAssertion: effect() just created the run.
      return this.store.runs(item.id).at(-1)!;
    });
    this.pump();
    return { ok: true, run: queued };
  }

  /** Stop one running run without cancelling its item; the foreman hears about it. */
  stopRun(
    runId: number,
  ):
    | { ok: true; run: Run }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    const run = this.store.runById(runId);
    if (!run) return { ok: false, code: "not_found", reason: "Run not found." };
    if (run.status !== "running")
      return {
        ok: false,
        code: "policy",
        reason: `Only a running run can be stopped. This run is ${run.status}.`,
      };
    const controller = this.control.controllers.get(runId);
    if (controller) {
      this.control.stopped.add(runId);
      controller.abort();
    } else {
      // No process of this Nakara runs it, so there is nothing to kill.
      this.store.transaction(() => {
        this.store.finishRun(run.id, {
          status: "cancelled",
          result: run.result,
          error: STOPPED,
          cost_usd: run.cost_usd,
          num_turns: run.num_turns,
          duration_ms: Date.now() - Date.parse(run.started_at),
          session_id: run.session_id,
          log_path: run.log_path,
        });
        reportStopped(this.store, run);
      });
      recordRunEnd(
        this.telemetry,
        this.telemetry.log.child({
          item_id: run.item_id,
          run_id: run.id,
          agent: run.agent,
        }),
        run,
        { status: "cancelled", stopped: true, costUsd: 0, error: STOPPED },
      );
    }
    this.pump();
    return { ok: true, run };
  }

  /** Re-run the last failed agent run in its session; it spends budget but is not a revision. */
  retry(
    itemId: number,
  ):
    | { ok: true; run: Run }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    const item = this.store.item(itemId);
    if (!item)
      return { ok: false, code: "not_found", reason: "Work item not found." };
    const runs = this.store.runs(itemId);
    const last = runs.findLast((r) => r.role === "agent");
    const refuse = (reason: string) =>
      ({ ok: false, code: "policy", reason }) as const;
    if (runs.some((r) => r.status === "queued" || r.status === "running"))
      return refuse("A run is already in progress. Wait for it to finish.");
    // Retry of a run that waits for a limit to reset resumes the wait now.
    if (limitWait(this.store, itemId)?.runs.length) {
      const [resumed] = resumeLimited(
        this.store,
        this.telemetry.log,
        itemId,
        "The operator retried before the limit reset.",
      );
      this.pump();
      if (resumed) return { ok: true, run: resumed };
      // biome-ignore lint/style/noNonNullAssertion: Work items are never deleted.
      return refuse(runLimitReached(policyState(this.store.item(itemId)!)));
    }
    if (last?.status !== "failed")
      return refuse("Only a failed agent run can be retried.");
    const agent = this.definition()?.agents.get(last.agent);
    if (!agent)
      return refuse(
        `Agent "${last.agent}" is no longer in the factory definition.`,
      );
    const verdict = checkRetry(policyState(item));
    if (!verdict.ok) return refuse(verdict.reason);
    const session = this.store.latestAgentSession(itemId, agent.name);
    // A review that failed without a verdict gave its review back; its retry
    // takes it again. One with a verdict still holds its review.
    const countsReview = last.counts_review && last.review_verdict === null;
    const queued = this.store.transaction(() => {
      this.store.applyPolicyState(
        itemId,
        countsReview
          ? { ...verdict.next, reviewCount: verdict.next.reviewCount + 1 }
          : verdict.next,
      );
      this.store.addMessage(
        itemId,
        "human",
        `Retry of ${agent.name} (run #${last.id}).`,
      );
      return this.store.createRun({
        item_id: itemId,
        role: "agent",
        agent: agent.name,
        agent_type: agent.type,
        harness: agent.harness.kind,
        model: agent.harness.model ?? null,
        session_id: session ?? null,
        status: "queued",
        input: session
          ? `Your previous run failed${last.error ? `: ${last.error}` : ""}. Continue the task where you left off.\n\nThe task was:\n\n${last.input}`
          : last.input,
        counts_review: countsReview ? 1 : 0,
      });
    });
    this.pump();
    return { ok: true, run: queued };
  }

  /**
   * Add `amountUsd` to the budget, and with `addReview` a review in the same
   * step; an item its budget had stopped wakes the foreman, once for both.
   */
  raiseBudget(
    itemId: number,
    {
      amountUsd,
      addReview = false,
    }: { amountUsd?: number | undefined; addReview?: boolean | undefined } = {},
  ):
    | { ok: true; item: WorkItem }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    const item = this.store.item(itemId);
    if (!item)
      return { ok: false, code: "not_found", reason: "Work item not found." };
    const raised = raiseBudget(policyState(item), amountUsd);
    if (!raised.ok) return { ok: false, code: "policy", reason: raised.reason };
    const budgetUsd = raised.next.budgetUsd;
    this.store.transaction(() => {
      this.store.updateItem(itemId, {
        budget_usd: budgetUsd,
        status: raised.next.status,
      });
      this.store.addMessage(
        itemId,
        "human",
        `Raised the budget to $${budgetUsd.toFixed(2)}.`,
      );
      if (raised.unblocked)
        this.store.addEvent(itemId, "budget_raised", {
          budgetUsd: budgetUsd.toFixed(2),
          costUsd: item.cost_usd.toFixed(2),
        });
      // Read again: the raise above may have made the item active.
      const now = this.store.item(itemId);
      const review = addReview && now && raiseReviewLimit(policyState(now));
      if (now && review && review.ok) this.applyReviewRaise(now, review);
    });
    this.pump();
    // biome-ignore lint/style/noNonNullAssertion: The item was read above.
    return { ok: true, item: this.store.item(itemId)! };
  }

  /** Add RUN_STEP runs to the item's limit; an item its run limit had stopped wakes the foreman. */
  raiseRunLimit(
    itemId: number,
  ):
    | { ok: true; item: WorkItem }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    const item = this.store.item(itemId);
    if (!item)
      return { ok: false, code: "not_found", reason: "Work item not found." };
    const raised = raiseRunLimit(policyState(item));
    if (!raised.ok) return { ok: false, code: "policy", reason: raised.reason };
    const maxRuns = raised.next.maxRuns;
    this.store.transaction(() => {
      this.store.updateItem(itemId, {
        max_runs: maxRuns,
        status: raised.next.status,
      });
      this.store.addMessage(
        itemId,
        "human",
        `Raised the run limit to ${maxRuns} runs.`,
      );
      if (raised.unblocked)
        this.store.addEvent(itemId, "run_limit_raised", {
          maxRuns: String(maxRuns),
          runCount: String(item.run_count),
        });
    });
    this.pump();
    // biome-ignore lint/style/noNonNullAssertion: The item was read above.
    return { ok: true, item: this.store.item(itemId)! };
  }

  /**
   * Add REVIEW_STEP reviews to the item's limit. An item that had used every
   * review wakes the foreman, which may review again.
   */
  raiseReviewLimit(
    itemId: number,
  ):
    | { ok: true; item: WorkItem }
    | { ok: false; code: "not_found" | "policy"; reason: string } {
    const item = this.store.item(itemId);
    if (!item)
      return { ok: false, code: "not_found", reason: "Work item not found." };
    const raised = raiseReviewLimit(policyState(item));
    if (!raised.ok) return { ok: false, code: "policy", reason: raised.reason };
    this.store.transaction(() => this.applyReviewRaise(item, raised));
    this.pump();
    // biome-ignore lint/style/noNonNullAssertion: The item was read above.
    return { ok: true, item: this.store.item(itemId)! };
  }

  /** Record a raised review limit; the caller holds the transaction and pumps. */
  private applyReviewRaise(
    item: WorkItem,
    raised: Extract<ReturnType<typeof raiseReviewLimit>, { ok: true }>,
  ): void {
    const maxReviews = raised.next.maxReviews;
    this.store.updateItem(item.id, {
      max_reviews: maxReviews,
      status: raised.next.status,
    });
    this.store.addMessage(
      item.id,
      "human",
      `Raised the review limit to ${maxReviews} review${maxReviews === 1 ? "" : "s"}.`,
    );
    if (!raised.unblocked) return;
    // The foreman asked how to go on once the reviews were used up: the
    // raise is the Operator's answer, so the question does not stay open
    // (#100). The event below is its one wake-up.
    const question = this.store
      .approvals(item.id)
      .find((a) => a.kind === "question" && a.status === "pending");
    if (question)
      this.store.resolveApproval(
        question.id,
        "answered",
        `Added a review: the limit is now ${maxReviews}.`,
      );
    this.store.addEvent(item.id, "review_limit_raised", {
      maxReviews: String(maxReviews),
      reviewCount: String(item.review_count),
      ...(question ? { answered: question.prompt.slice(0, 300) } : {}),
    });
  }

  /** Cancel the work item: its queued and running runs, pending events and workspace. */
  async cancel(itemId: number): Promise<void> {
    stopItemRuns(this.store, this.control, itemId);
    this.store.updateItem(itemId, { stage: "cancelled", status: "done" });
    // A closed item drops its wait for a limit to reset.
    resumeLimited(this.store, this.telemetry.log, itemId, "");
    this.store.addMessage(itemId, "factory", "Cancelled by the operator.");
    this.store.markEventsProcessed(
      this.store.pendingEvents(itemId).map((e) => e.id),
    );
    await removeWorkspace(itemId, this.config);
  }
}
