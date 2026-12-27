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
import { now, Repository, transaction } from "./repository.ts";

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
  /** The first Work Item of the offer it was made in with others (#46); null for one made alone. */
  link_group: number | null;
  /** The Repository Rules it works by, as JSON (domain/repository-plan.ts reads it); null before its first Foreman Turn. */
  repository_plan: string | null;
}

/** One end of a link between Work Items (#148), as each item shows the other. */
export interface LinkedItem {
  id: number;
  title: string;
  /** Its factory's slug; null when the item no longer exists. */
  factory: string | null;
  stage: Stage;
  /** Its PR merged, or, for one an item waited for, the link was released (#46). */
  merged: boolean;
}

/** Whether a Work Item closed without merging. */
export const linkClosed = (link: Pick<LinkedItem, "merged" | "stage">) =>
  !link.merged && (link.stage === "complete" || link.stage === "cancelled");

/** A Linked Work Item as the Foreman and the Operator name it: "ledger #7". */
export const linkLabel = (link: Pick<LinkedItem, "id" | "factory">) =>
  link.factory !== null
    ? `${link.factory} #${link.id}`
    : link.id === 0
      ? "a Work Item lost in a rollback"
      : `deleted Work Item #${link.id}`;

/** Why a link between Work Items was refused (#148). */
export class LinkRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkRefused";
  }
}

/** An open Work Item whose Foreman must hear of its links (#46). */
export interface LinkDue {
  itemId: number;
  waitsFor: LinkedItem[];
  /** Those that closed without merging, and it was not told so yet. */
  closed: LinkedItem[];
}

type LinkedRow = {
  id: number;
  title: string | null;
  factory: string | null;
  stage: Stage | null;
  merged: number;
};
/** A missing item reads as cancelled: it will never merge (#46). */
const linked = (r: LinkedRow): LinkedItem => ({
  id: r.id,
  title: r.title ?? "",
  factory: r.factory,
  stage: r.stage ?? "cancelled",
  merged: r.merged === 1,
});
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
    /** The Work Items it waits for (#148, #46): it waits in Intake until the PR of each merges. */
    waitsFor?: readonly number[];
    /** The first Work Item of the offer it is made in (#46). */
    linkGroup?: number | null;
  }): WorkItem {
    return transaction(this.db, () => this.insertItem(input));
  }

  private insertItem(
    input: Parameters<ItemRepository["createItem"]>[0],
  ): WorkItem {
    const t = now();
    const waitsFor = input.waitsFor ?? [];
    this.checkLinks(waitsFor);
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
      `INSERT INTO work_items (title, request, requester, source, source_ref, source_url, repo, automation, automation_instructions, automation_display_name, issue_url, request_edited, budget_usd, max_runs, max_reviews, max_revisions, attempts, spec_rule, spec_requested, gate_checks, factory_id, conversation_id, link_group, status, created_at, updated_at)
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
      input.linkGroup ?? null,
      // A Linked Work Item waits in Intake until the others' PRs merge.
      waitsFor.length ? "waiting_human" : "active",
      t,
      t,
    );
    this.addLinks(id, waitsFor);
    this.changed(id);
    // biome-ignore lint/style/noNonNullAssertion: The synchronous insert or aggregate query guarantees a row; preserve the existing runtime behavior.
    return this.item(id)!;
  }

  /** Refuses a link to a Work Item that does not exist, or two to the same. */
  private checkLinks(waitsFor: readonly number[]): void {
    for (const [i, other] of waitsFor.entries()) {
      if (!this.item(other))
        throw new LinkRefused(`Work Item #${other} does not exist.`);
      if (waitsFor.indexOf(other) !== i)
        throw new LinkRefused(`Work Item #${other} is named twice.`);
    }
  }

  private addLinks(id: number, waitsFor: readonly number[]): void {
    for (const other of waitsFor)
      this.run(
        "INSERT INTO work_item_links (item_id, waits_for_id) VALUES (?, ?)",
        id,
        other,
      );
  }

  /**
   * Make a Work Item wait for these others, instead of what it waited for
   * (#148, #46). Refused when its links were released, or it would wait for
   * itself, for a Work Item that does not exist, for one twice, or close a
   * cycle.
   */
  link(id: number, waitsFor: readonly number[]): void {
    transaction(this.db, () => {
      if (
        this.get(
          "SELECT 1 FROM work_item_links WHERE item_id = ? AND released_at IS NOT NULL",
          id,
        )
      )
        throw new LinkRefused(`Work Item #${id} no longer waits.`);
      if (waitsFor.includes(id))
        throw new LinkRefused("A Work Item cannot wait for itself.");
      this.checkLinks(waitsFor);
      for (const other of waitsFor) {
        // Walk all that the other waits for: reaching this item closes a cycle.
        const seen = new Set<number>();
        const next = [other];
        for (let at = next.pop(); at !== undefined; at = next.pop()) {
          if (at === id)
            throw new LinkRefused(
              `Work Item #${other} already waits for #${id}, so #${id} waiting for it would make a cycle.`,
            );
          if (seen.has(at)) continue;
          seen.add(at);
          next.push(...this.waitsFor(at).map((l) => l.id));
        }
      }
      this.run("DELETE FROM work_item_links WHERE item_id = ?", id);
      this.addLinks(id, waitsFor);
    });
    this.changed(id);
  }

  /** What a Work Item waits for, and what waits for it (#148), by id. */
  links(id: number): { waitsFor: LinkedItem[]; waitedBy: LinkedItem[] } {
    return {
      waitsFor: this.waitsFor(id),
      waitedBy: this.all<LinkedRow>(
        `SELECT w.id, w.title, f.slug AS factory, w.stage, w.pr_merged AS merged
         FROM work_item_links l
         JOIN work_items w ON w.id = l.item_id
         JOIN factories f ON f.id = w.factory_id
         WHERE l.waits_for_id = ? ORDER BY w.id`,
        id,
      ).map(linked),
    };
  }

  /** What a Work Item waits for, by id: links()'s half that lists read for each item. */
  waitsFor(id: number): LinkedItem[] {
    // Most items have no link: lists ask for each, so the join waits for one.
    if (!this.get("SELECT 1 FROM work_item_links WHERE item_id = ?", id))
      return [];
    return this.all<LinkedRow>(
      `SELECT l.waits_for_id AS id, o.title, f.slug AS factory, o.stage,
              (l.released_at IS NOT NULL OR COALESCE(o.pr_merged, 0) = 1) AS merged
       FROM work_item_links l
       LEFT JOIN work_items o ON o.id = l.waits_for_id
       LEFT JOIN factories f ON f.id = o.factory_id
       WHERE l.item_id = ? ORDER BY l.waits_for_id`,
      id,
    ).map(linked);
  }

  /** The open Work Items whose links are not released. */
  private waitingItems(): { id: number; waitsFor: LinkedItem[] }[] {
    return this.all<{ id: number }>(
      `SELECT DISTINCT w.id FROM work_item_links l
       JOIN work_items w ON w.id = l.item_id
       WHERE l.released_at IS NULL AND w.stage NOT IN ('complete','cancelled')
       ORDER BY w.id`,
    ).map(({ id }) => ({ id, waitsFor: this.waitsFor(id) }));
  }

  /**
   * Open Work Items held by their links (#148, #46). `runs` start no agent
   * run until their links are released. `turns` start no Foreman Turn
   * either; the rest of `runs` may take one, for a dependency of theirs
   * closed without merging and the Operator must be asked.
   */
  heldItems(): { runs: Set<number>; turns: Set<number> } {
    const waiting = this.waitingItems();
    return {
      runs: new Set(waiting.map((w) => w.id)),
      turns: new Set(
        waiting.filter((w) => !w.waitsFor.some(linkClosed)).map((w) => w.id),
      ),
    };
  }

  /**
   * Open Work Items whose Foreman must hear of their links (#46): one they
   * wait for closed without merging and they were not told, or all merged.
   */
  linksDue(): LinkDue[] {
    return this.waitingItems().flatMap(({ id, waitsFor }) => {
      const told = new Set(
        this.all<{ id: number }>(
          "SELECT waits_for_id AS id FROM work_item_links WHERE item_id = ? AND closed_told_at IS NOT NULL",
          id,
        ).map((r) => r.id),
      );
      const closed = waitsFor.filter((l) => linkClosed(l) && !told.has(l.id));
      return closed.length || waitsFor.every((l) => l.merged)
        ? [{ itemId: id, waitsFor, closed }]
        : [];
    });
  }

  /** The Work Item was told that `other` closed without merging. */
  closedTold(id: number, other: number): void {
    this.run(
      "UPDATE work_item_links SET closed_told_at = ? WHERE item_id = ? AND waits_for_id = ?",
      now(),
      id,
      other,
    );
  }

  /** The Work Item may start, for good: whatever the others do next. */
  releaseLinks(id: number): void {
    this.run(
      "UPDATE work_item_links SET released_at = ? WHERE item_id = ? AND released_at IS NULL",
      now(),
      id,
    );
    this.changed(id);
  }

  /**
   * Go on without one Work Item it waits for (#46): that link goes, and the
   * item is released when all that is left has merged. Undefined when it has
   * no unreleased link to that one.
   */
  goOnWithout(id: number, otherId: number): { released: boolean } | undefined {
    return transaction(this.db, () => {
      const { changes } = this.db
        .prepare(
          "DELETE FROM work_item_links WHERE item_id = ? AND waits_for_id = ? AND released_at IS NULL",
        )
        .run(id, otherId);
      if (!changes) return undefined;
      const released = this.waitsFor(id).every((l) => l.merged);
      if (released) this.releaseLinks(id);
      this.changed(id);
      return { released };
    });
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
