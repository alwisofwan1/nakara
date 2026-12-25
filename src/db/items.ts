import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  budgetLow,
  type ItemStatus,
  parseGateChecks,
  type PolicyState,
  type SpecRule,
  type SpecState,
  type Stage,
  SpecRequestRefused,
} from "../domain/policy.ts";
import type { FactorySettingsRepository } from "./factory-settings.ts";
import type { Notifier } from "./notifier.ts";
import { now, Repository } from "./repository.ts";

export interface WorkItem {
  id: number;
  title: string;
  request: string;
  requester: string | null;
  source:
    | "manual"
    | "github"
    | "schedule"
    | "telegram"
    | "slack"
    | "conversation"
    /** An MCP client with an Access Token (#242); `source_ref` names the token. */
    | "mcp";
  source_ref: string | null;
  source_url: string | null;
  repo: string | null;
  automation: string | null;
  /** The instructions of the Automation that created the item, copied at creation; null for other items and items before migration 020. */
  automation_instructions: string | null;
  /** That Automation's display name, copied at creation; null when it had none. */
  automation_display_name: string | null;
  stage: Stage;
  status: ItemStatus;
  spec_state: SpecState;
  review_count: number;
  revision_count: number;
  cost_usd: number;
  budget_usd: number;
  /** How many runs the item may start: foreman turns and agent runs, failed ones included. */
  max_runs: number;
  /** The runs the item started, of every role and however they ended. */
  run_count: number;
  /** How many reviews the item may run, copied from its factory when it was created. */
  max_reviews: number;
  /** How many revisions the item may take, copied from its factory when it was created. */
  max_revisions: number;
  /** How many Best-of-N attempts its first implement runs (#23), copied from its factory or set for it. */
  attempts: number;
  /** Whether the item needs a Spec, copied from its factory when it was created. */
  spec_rule: SpecRule;
  /** 1 when the item asked for a Spec, which only the `when_asked` rule allows. */
  spec_requested: number;
  /** JSON array of the Handoff Gate checks the item's factory added, copied when it was created; '[]' for items before migration 021. */
  gate_checks: string;
  /** 1 when someone without write access edited the request after the Factory Label was applied. */
  request_edited: number;
  issue_url: string | null;
  pr_url: string | null;
  pr_merged: number;
  foreman_session: string | null;
  foreman_turns: number;
  created_at: string;
  updated_at: string;
  factory_id: number;
  /** The Conversation it was made from (#145), if any. */
  conversation_id: number | null;
  /** The Work Item it waits for (#148), possibly in another factory. */
  waits_for: number | null;
  /** The Repository Rules it works by, as JSON (domain/repository-plan.ts reads it); null before its first Foreman Turn. */
  repository_plan: string | null;
}

/** One end of a link between Work Items (#148), as each item shows the other. */
export interface LinkedItem {
  id: number;
  title: string;
  /** Its factory's slug. */
  factory: string;
  stage: Stage;
  merged: boolean;
}

/** Why a link between Work Items was refused (#148). */
export class LinkRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkRefused";
  }
}

/** A link whose Work Item can go on: the other merged, or closed without. */
export interface LinkDue {
  itemId: number;
  otherId: number;
  kind: "dependency_merged" | "dependency_closed";
}

export function policyState(item: WorkItem): PolicyState {
  return {
    stage: item.stage,
    status: item.status,
    specState: item.spec_state,
    reviewCount: item.review_count,
    revisionCount: item.revision_count,
    costUsd: item.cost_usd,
    budgetUsd: item.budget_usd,
    runCount: item.run_count,
    maxRuns: item.max_runs,
    maxReviews: item.max_reviews,
    maxRevisions: item.max_revisions,
    attempts: item.attempts,
    specRule: item.spec_rule,
    specRequested: item.spec_requested === 1,
    gateChecks: parseGateChecks(item.gate_checks),
    // Only the item's runs tell; callers that judge a handoff fill them
    // (policyFor). Unknown counts as not met, so nothing passes by omission.
    reviewAccepted: false,
    verificationPassed: false,
    prUrl: item.pr_url,
    prMerged: item.pr_merged === 1,
  };
}

/** Reads and writes the work_items table. */
export class ItemRepository extends Repository {
  private readonly settings: FactorySettingsRepository;

  constructor(
    db: DatabaseSync,
    notifier: Notifier,
    settings: FactorySettingsRepository,
  ) {
    super(db, notifier);
    this.settings = settings;
  }

  /** A work item changed: the status bar, the item lists, and the item itself. */
  private changed(id: number): void {
    this.notifier.notify({ type: "status", id: "global" });
    this.notifier.notify({ type: "items", id: "global" });
    this.notifier.notify({ type: "item", id: String(id) });
  }

  createItem(input: {
    title: string;
    request: string;
    requester?: string | null;
    source: WorkItem["source"];
    sourceRef?: string | null;
    sourceUrl?: string | null;
    repo?: string | null;
    automation?: string | null;
    /** The Automation's instructions and display name, copied so later edits leave the item alone. */
    automationInstructions?: string | null;
    automationDisplayName?: string | null;
    issueUrl?: string | null;
    requestEdited?: boolean;
    /** Ask for a Spec; refused unless the factory's rule is `when_asked`. */
    specRequested?: boolean;
    /** Overrides the factory's Budget per Work Item. */
    budgetUsd?: number;
    /** Overrides the factory's Best-of-N attempts (#23). */
    attempts?: number;
    /** The owning factory; the first factory when omitted. */
    factoryId?: number;
    /** The Conversation it is made from. */
    conversationId?: number | null;
    /** The Work Item it waits for (#148): it waits in Intake until that one's PR merges. */
    waitsFor?: number | null;
  }): WorkItem {
    const t = now();
    const waitsFor = input.waitsFor ?? null;
    if (waitsFor !== null && !this.item(waitsFor))
      throw new LinkRefused(`Work Item #${waitsFor} does not exist.`);
    const factoryId =
      input.factoryId ??
      // biome-ignore lint/style/noNonNullAssertion: Migration 005 seeds a factory.
      this.get<{ id: number }>("SELECT MIN(id) AS id FROM factories")!.id;
    // A snapshot: changing the factory's limits later leaves this item alone.
    const limits = this.settings.settings(factoryId);
    // ADR-0006 rule 3: an item cannot opt out of `always` or into `never`.
    if (input.specRequested && limits.specRule !== "when_asked")
      throw new SpecRequestRefused(limits.specRule);
    const id = this.run(
      `INSERT INTO work_items (title, request, requester, source, source_ref, source_url, repo, automation, automation_instructions, automation_display_name, issue_url, request_edited, budget_usd, max_runs, max_reviews, max_revisions, attempts, spec_rule, spec_requested, gate_checks, factory_id, conversation_id, waits_for, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.title,
      input.request,
      input.requester ?? null,
      input.source,
      input.sourceRef ?? null,
      input.sourceUrl ?? null,
      input.repo ?? null,
      input.automation ?? null,
      input.automationInstructions ?? null,
      input.automationDisplayName ?? null,
      input.issueUrl ?? null,
      input.requestEdited ? 1 : 0,
      input.budgetUsd ?? limits.budgetUsd,
      limits.maxRuns,
      limits.maxReviews,
      limits.maxRevisions,
      input.attempts ?? limits.attempts,
      limits.specRule,
      input.specRequested ? 1 : 0,
      JSON.stringify(limits.gateChecks),
      factoryId,
      input.conversationId ?? null,
      waitsFor,
      // A Linked Work Item waits in Intake until the other's PR merges.
      waitsFor === null ? "active" : "waiting_human",
      t,
      t,
    );
    this.changed(id);
    // biome-ignore lint/style/noNonNullAssertion: The synchronous insert or aggregate query guarantees a row; preserve the existing runtime behavior.
    return this.item(id)!;
  }

  /**
   * Make a Work Item wait for another (#148), or for none (null): Going on
   * without it. Refused when it would wait for itself, for a Work Item that
   * does not exist, or close a cycle.
   */
  link(id: number, waitsFor: number | null): void {
    if (waitsFor !== null) {
      if (waitsFor === id)
        throw new LinkRefused("A Work Item cannot wait for itself.");
      if (!this.item(waitsFor))
        throw new LinkRefused(`Work Item #${waitsFor} does not exist.`);
      // Walk what the other waits for: reaching this item closes a cycle.
      const seen = new Set<number>();
      for (
        let at: number | null = waitsFor;
        at !== null && !seen.has(at);
        at = this.item(at)?.waits_for ?? null
      ) {
        if (at === id)
          throw new LinkRefused(
            `Work Item #${waitsFor} already waits for #${id}, so #${id} waiting for it would make a cycle.`,
          );
        seen.add(at);
      }
    }
    this.updateItem(id, { waits_for: waitsFor });
  }

  /** What a Work Item waits for, and what waits for it (#148). */
  links(id: number): { waitsFor: LinkedItem | null; waitedBy: LinkedItem[] } {
    const select = `SELECT w.id, w.title, f.slug AS factory, w.stage, w.pr_merged
       FROM work_items w JOIN factories f ON f.id = w.factory_id`;
    const linked = (r: {
      id: number;
      title: string;
      factory: string;
      stage: Stage;
      pr_merged: number;
    }): LinkedItem => ({
      id: r.id,
      title: r.title,
      factory: r.factory,
      stage: r.stage,
      merged: r.pr_merged === 1,
    });
    const other = this.get<Parameters<typeof linked>[0]>(
      `${select} WHERE w.id = (SELECT waits_for FROM work_items WHERE id = ?)`,
      id,
    );
    return {
      waitsFor: other ? linked(other) : null,
      waitedBy: this.all<Parameters<typeof linked>[0]>(
        `${select} WHERE w.waits_for = ? ORDER BY w.id`,
        id,
      ).map(linked),
    };
  }

  /**
   * Open Work Items held by their link (#148): the Work Item each waits for
   * is still open with no merged Pull Request. They start no Run.
   */
  heldItems(): Set<number> {
    return new Set(
      this.all<{ id: number }>(
        `SELECT w.id FROM work_items w JOIN work_items o ON o.id = w.waits_for
         WHERE w.stage NOT IN ('complete','cancelled')
           AND o.pr_merged = 0 AND o.stage NOT IN ('complete','cancelled')
         ORDER BY w.id`,
      ).map((r) => r.id),
    );
  }

  /**
   * Links whose Work Item can go on and has not been told (#148): the other's
   * PR merged (dependency_merged), or it closed without (dependency_closed).
   */
  linksDue(): LinkDue[] {
    return this.all<{ itemId: number; otherId: number; merged: number }>(
      `SELECT w.id AS itemId, o.id AS otherId, o.pr_merged AS merged
       FROM work_items w JOIN work_items o ON o.id = w.waits_for
       WHERE w.stage NOT IN ('complete','cancelled')
         AND (o.pr_merged = 1 OR o.stage IN ('complete','cancelled'))
         AND NOT EXISTS (
           SELECT 1 FROM events e WHERE e.item_id = w.id
             AND e.kind IN ('dependency_merged','dependency_closed')
             AND json_extract(e.payload, '$.waitsFor') = o.id)
       ORDER BY w.id`,
    ).map(({ itemId, otherId, merged }) => ({
      itemId,
      otherId,
      kind: merged ? "dependency_merged" : "dependency_closed",
    }));
  }

  /** The Work Items made from each of these Conversations, oldest first. */
  itemsOfConversations(
    ids: readonly number[],
  ): Map<number, { id: number; title: string }[]> {
    const made = new Map<number, { id: number; title: string }[]>();
    if (!ids.length) return made;
    for (const row of this.all<{
      conversation_id: number;
      id: number;
      title: string;
    }>(
      `SELECT conversation_id, id, title FROM work_items
       WHERE conversation_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
      JSON.stringify(ids),
    ))
      made.set(row.conversation_id, [
        ...(made.get(row.conversation_id) ?? []),
        { id: row.id, title: row.title },
      ]);
    return made;
  }

  item(id: number): WorkItem | undefined {
    return this.get<WorkItem>("SELECT * FROM work_items WHERE id = ?", id);
  }

  itemByIssueUrl(url: string): WorkItem | undefined {
    return this.get<WorkItem>(
      "SELECT * FROM work_items WHERE issue_url = ?",
      url,
    );
  }

  itemBySourceRef(ref: string): WorkItem | undefined {
    return this.get<WorkItem>(
      "SELECT * FROM work_items WHERE source_ref = ?",
      ref,
    );
  }

  /** Open items, or the latest 200; only one factory's with `factoryId`. */
  items(filter: { open?: boolean; factoryId?: number } = {}): WorkItem[] {
    const factory = filter.factoryId ?? null;
    return filter.open
      ? this.all<WorkItem>(
          "SELECT * FROM work_items WHERE stage NOT IN ('complete','cancelled') AND (? IS NULL OR factory_id = ?) ORDER BY updated_at DESC",
          factory,
          factory,
        )
      : this.all<WorkItem>(
          "SELECT * FROM work_items WHERE (? IS NULL OR factory_id = ?) ORDER BY updated_at DESC LIMIT 200",
          factory,
          factory,
        );
  }

  /**
   * A factory's Work Items by when they began, newest first (#234): `limit`
   * at most, those that began before `before` (at the same time, a lower id).
   */
  timeline(
    factoryId: number,
    before: { at: string; id: number } | null,
    limit: number,
  ): WorkItem[] {
    return this.all<WorkItem>(
      `SELECT * FROM work_items WHERE factory_id = ?
         AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      factoryId,
      before?.at ?? null,
      before?.at ?? null,
      before?.at ?? null,
      before?.id ?? 0,
      limit,
    );
  }

  /** How many Work Items a factory has (#234). */
  countOf(factoryId: number): number {
    return (
      this.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM work_items WHERE factory_id = ?",
        factoryId,
      )?.n ?? 0
    );
  }

  closedItems(limit: number, factoryId?: number): WorkItem[] {
    return this.all<WorkItem>(
      "SELECT * FROM work_items WHERE stage IN ('complete','cancelled') AND (? IS NULL OR factory_id = ?) ORDER BY updated_at DESC LIMIT ?",
      factoryId ?? null,
      factoryId ?? null,
      limit,
    );
  }

  /**
   * What closed work came to: its pull requests, merged or closed unmerged,
   * the revisions they took, and for each merged one the hours from request
   * to its last merge (a spec PR can merge first). Cost counts every closed
   * item, so work that ended without a merge is paid for by the merged PRs.
   */
  outcomes(
    factoryId?: number,
    /** Only items that ran Best-of-N attempts (true), or only those that did not (false), #23. */
    bestOfN?: boolean,
  ): {
    /** Closed items. */
    items: number;
    prs: number;
    merged: number;
    revisions: number;
    costUsd: number;
    cycleHours: number[];
  } {
    const attempts = bestOfN === undefined ? null : bestOfN ? 1 : 0;
    const totals = this.get<{
      items: number;
      prs: number;
      merged: number;
      revisions: number;
      cost: number;
    }>(
      `SELECT COUNT(*) AS items,
              COALESCE(SUM(pr_url IS NOT NULL), 0) AS prs,
              COALESCE(SUM(pr_url IS NOT NULL AND pr_merged = 1), 0) AS merged,
              COALESCE(SUM(CASE WHEN pr_url IS NOT NULL THEN revision_count END), 0) AS revisions,
              COALESCE(SUM(cost_usd), 0) AS cost
       FROM work_items w
       WHERE stage IN ('complete','cancelled') AND (? IS NULL OR factory_id = ?)
         AND (? IS NULL OR EXISTS (SELECT 1 FROM item_attempts a WHERE a.item_id = w.id) = ?)`,
      factoryId ?? null,
      factoryId ?? null,
      attempts,
      attempts,
    );
    const cycles = this.all<{ created_at: string; merged_at: string }>(
      `SELECT created_at,
              (SELECT MAX(e.created_at) FROM events e
               WHERE e.item_id = w.id AND e.kind = 'pr_merged') AS merged_at
       FROM work_items w
       WHERE stage IN ('complete','cancelled') AND pr_merged = 1
         AND (? IS NULL OR factory_id = ?)
         AND (? IS NULL OR EXISTS (SELECT 1 FROM item_attempts a WHERE a.item_id = w.id) = ?)`,
      factoryId ?? null,
      factoryId ?? null,
      attempts,
      attempts,
    );
    return {
      items: totals?.items ?? 0,
      prs: totals?.prs ?? 0,
      merged: totals?.merged ?? 0,
      revisions: totals?.revisions ?? 0,
      costUsd: totals?.cost ?? 0,
      cycleHours: cycles
        .filter((c) => c.merged_at)
        .map(
          (c) =>
            (Date.parse(c.merged_at) - Date.parse(c.created_at)) / 3_600_000,
        )
        .sort((a, b) => a - b),
    };
  }

  /** Work Items with a pull request merged since `since`, of one factory or all. */
  mergedSince(since: string, factoryId?: number): number {
    return (
      this.get<{ n: number }>(
        `SELECT COUNT(DISTINCT e.item_id) AS n FROM events e
         JOIN work_items w ON w.id = e.item_id
         WHERE e.kind = 'pr_merged' AND e.created_at >= ?
           AND (? IS NULL OR w.factory_id = ?)`,
        since,
        factoryId ?? null,
        factoryId ?? null,
      )?.n ?? 0
    );
  }

  /**
   * The Work Items that closed in [from, to): how many merged, and what all
   * of them cost, as outcomes() counts it for all time.
   */
  closedBetween(
    from: string,
    to: string,
    factoryId?: number,
  ): { merged: number; costUsd: number } {
    const row = this.get<{ merged: number; cost: number }>(
      `SELECT COALESCE(SUM(pr_url IS NOT NULL AND pr_merged = 1), 0) AS merged,
              COALESCE(SUM(cost_usd), 0) AS cost
       FROM (SELECT w.*, (SELECT MAX(t.at) FROM stage_transitions t
                          WHERE t.item_id = w.id AND t.to_stage IN ('complete','cancelled')) AS closed_at
             FROM work_items w
             WHERE w.stage IN ('complete','cancelled') AND (? IS NULL OR w.factory_id = ?))
       WHERE closed_at >= ? AND closed_at < ?`,
      factoryId ?? null,
      factoryId ?? null,
      from,
      to,
    );
    return { merged: row?.merged ?? 0, costUsd: row?.cost ?? 0 };
  }

  totalCost(factoryId?: number): number {
    return (
      this.get<{ cost: number }>(
        "SELECT COALESCE(SUM(cost_usd), 0) AS cost FROM work_items WHERE (? IS NULL OR factory_id = ?)",
        factoryId ?? null,
        factoryId ?? null,
      )?.cost ?? 0
    );
  }

  /** Everyone who has requested work, for the New work form. */
  requesters(): string[] {
    return this.all<{ requester: string }>(
      "SELECT DISTINCT requester FROM work_items WHERE requester IS NOT NULL ORDER BY requester",
    ).map((r) => r.requester);
  }

  automationHistory(name: string): { count: number; items: WorkItem[] } {
    const count =
      this.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM work_items WHERE automation = ?",
        name,
      )?.count ?? 0;
    const items = this.all<WorkItem>(
      "SELECT * FROM work_items WHERE automation = ? ORDER BY id DESC LIMIT 5",
      name,
    );
    return { count, items };
  }

  itemsWithOpenPr(): WorkItem[] {
    return this.all<WorkItem>(
      "SELECT * FROM work_items WHERE pr_url IS NOT NULL AND pr_merged = 0 AND stage NOT IN ('complete','cancelled')",
    );
  }

  /**
   * A factory's recorded stage moves, counted per edge (from null: the stage an
   * item started in), and its agent runs counted per agent type.
   */
  stageFlow(factoryId?: number): {
    transitions: { from: Stage | null; to: Stage; count: number }[];
    runs: { agentType: string; count: number }[];
  } {
    const f = [factoryId ?? null, factoryId ?? null] as const;
    return {
      transitions: this.all(
        `SELECT t.from_stage AS "from", t.to_stage AS "to", COUNT(*) AS count
         FROM stage_transitions t JOIN work_items w ON w.id = t.item_id
         WHERE (? IS NULL OR w.factory_id = ?) GROUP BY 1, 2`,
        ...f,
      ),
      runs: this.all(
        `SELECT r.agent_type AS agentType, COUNT(*) AS count
         FROM runs r JOIN work_items w ON w.id = r.item_id
         WHERE r.role = 'agent' AND r.agent_type IS NOT NULL
         AND (? IS NULL OR w.factory_id = ?) GROUP BY 1`,
        ...f,
      ),
    };
  }

  /** The branches the other open items of its factory work on, where one was settled. */
  workBranches(item: Pick<WorkItem, "id" | "factory_id">): string[] {
    return this.all<{ branch: string }>(
      `SELECT json_extract(repository_plan, '$.work.branch') AS branch
       FROM work_items
       WHERE factory_id = ? AND id != ? AND stage NOT IN ('complete', 'cancelled')
         AND json_extract(repository_plan, '$.work.branch') IS NOT NULL`,
      item.factory_id,
      item.id,
    ).map((r) => r.branch);
  }

  updateItem(
    id: number,
    patch: Partial<Omit<WorkItem, "id" | "created_at">>,
  ): void {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return;
    const sets = entries.map(([k]) => `${k} = ?`).join(", ");
    this.run(
      `UPDATE work_items SET ${sets}, updated_at = ? WHERE id = ?`,
      ...entries.map(([, v]) =>
        typeof v === "boolean" ? Number(v) : (v as SQLInputValue),
      ),
      now(),
      id,
    );
    this.changed(id);
  }

  applyPolicyState(id: number, s: PolicyState): void {
    this.updateItem(id, {
      stage: s.stage,
      status: s.status,
      spec_state: s.specState,
      review_count: s.reviewCount,
      revision_count: s.revisionCount,
      pr_url: s.prUrl,
      pr_merged: s.prMerged ? 1 : 0,
    });
  }

  /** A review that ended without a verdict no longer counts toward max_reviews (see RunRepository). */
  giveBackReview(id: number): void {
    this.run(
      "UPDATE work_items SET review_count = MAX(review_count - 1, 0), updated_at = ? WHERE id = ?",
      now(),
      id,
    );
    this.changed(id);
  }

  /** Count one more run of the item, whatever its role or however it ends. */
  countRun(id: number): void {
    this.run(
      "UPDATE work_items SET run_count = run_count + 1, updated_at = ? WHERE id = ?",
      now(),
      id,
    );
    this.changed(id);
  }

  /**
   * Add spend to the item; the spend that takes it to its Budget tells the
   * Operator, and so does the spend that first brings it close.
   */
  addCost(id: number, usd: number): void {
    if (usd <= 0) return;
    // A finished item's last spend asks nothing of the Operator.
    const before = this.get<Pick<WorkItem, "cost_usd" | "budget_usd">>(
      "SELECT cost_usd, budget_usd FROM work_items WHERE id = ? AND stage NOT IN ('complete', 'cancelled')",
      id,
    );
    this.run(
      "UPDATE work_items SET cost_usd = cost_usd + ?, updated_at = ? WHERE id = ?",
      usd,
      now(),
      id,
    );
    this.changed(id);
    if (!before) return;
    const budgetUsd = before.budget_usd;
    const low = (costUsd: number) => budgetLow({ costUsd, budgetUsd });
    if (low(before.cost_usd + usd) && !low(before.cost_usd))
      this.notifier.needsYou({
        itemId: id,
        event: "paused",
        what: `It has spent $${(before.cost_usd + usd).toFixed(2)} of its $${budgetUsd.toFixed(2)} Budget. Raise the budget now to keep it from stopping.`,
      });
    if (
      before.cost_usd < before.budget_usd &&
      before.cost_usd + usd >= before.budget_usd
    )
      this.notifier.needsYou({
        itemId: id,
        event: "paused",
        what: `It reached its Budget ($${(before.cost_usd + usd).toFixed(2)} of $${before.budget_usd.toFixed(2)}). Raise the budget to continue, or cancel it.`,
      });
  }
}
