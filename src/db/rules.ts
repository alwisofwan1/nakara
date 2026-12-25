import type {
  Evidence,
  Need,
  RuleField,
  RuleValue,
  Strength,
} from "../domain/rules-proposal.ts";
import { now, Repository } from "./repository.ts";

/** One read-only look at a factory's repositories. */
export interface RulesCheck {
  id: number;
  status: "running" | "done" | "failed";
  harness: string;
  model: string | null;
  needs: Need[];
  /** Why it failed; for a check that is done, which repositories it could not read. */
  error: string | null;
  costUsd: number;
  startedAt: string;
  endedAt: string | null;
}

export interface RulesProposal {
  id: number;
  repo: string;
  field: RuleField;
  value: RuleValue;
  evidence: Evidence[];
  strength: Strength;
  /** applied: by Nakara, without waiting. replaced: a later check looked again. */
  status:
    | "waiting"
    | "applied"
    | "approved"
    | "refused"
    | "undone"
    | "replaced";
  /** The Work Item whose Foreman proposed it; null when a check did. */
  itemId: number | null;
}

type Rule = Pick<RulesProposal, "repo" | "field" | "value">;
export type NewProposal = Omit<RulesProposal, "id" | "itemId">;

interface CheckRow {
  id: number;
  status: RulesCheck["status"];
  harness: string;
  model: string | null;
  needs: string;
  error: string | null;
  cost_usd: number;
  started_at: string;
  ended_at: string | null;
}
type ProposalRow = Omit<RulesProposal, "value" | "evidence"> & {
  value: string;
  evidence: string;
};

const proposal = (row: ProposalRow): RulesProposal => ({
  ...row,
  value: JSON.parse(row.value) as RuleValue,
  evidence: JSON.parse(row.evidence) as Evidence[],
});

const PROPOSAL =
  "id, repo, field, value, evidence, strength, status, item_id AS itemId";

/** Reads and writes the rules checks and what they proposed. */
export class RulesRepository extends Repository {
  private changed(): void {
    this.notifier.notify({ type: "factories", id: "global" });
  }

  /** The factory's last check. */
  latest(factoryId: number): RulesCheck | null {
    const row = this.get<CheckRow>(
      "SELECT * FROM rules_checks WHERE factory_id = ? ORDER BY id DESC LIMIT 1",
      factoryId,
    );
    return row
      ? {
          id: row.id,
          status: row.status,
          harness: row.harness,
          model: row.model,
          needs: JSON.parse(row.needs) as Need[],
          error: row.error,
          costUsd: row.cost_usd,
          startedAt: row.started_at,
          endedAt: row.ended_at,
        }
      : null;
  }

  start(factoryId: number, harness: string, model: string | null): number {
    const id = this.run(
      "INSERT INTO rules_checks (factory_id, status, harness, model, started_at) VALUES (?, 'running', ?, ?, ?)",
      factoryId,
      harness,
      model,
      now(),
    );
    this.changed();
    return id;
  }

  /** End a check; its proposals take the place of those of earlier checks that still waited. */
  finish(
    id: number,
    factoryId: number,
    result: {
      costUsd: number;
      error?: string | undefined;
      /** The repositories a check that is done could not read, and why. */
      skipped?: string | undefined;
      needs?: Need[] | undefined;
      proposals?: NewProposal[] | undefined;
    },
  ): void {
    this.run(
      "UPDATE rules_checks SET status = ?, error = ?, needs = ?, cost_usd = ?, ended_at = ? WHERE id = ?",
      result.error === undefined ? "done" : "failed",
      result.error ?? (result.skipped || null),
      JSON.stringify(result.needs ?? []),
      result.costUsd,
      now(),
      id,
    );
    if (result.error === undefined)
      this.run(
        "UPDATE rules_proposals SET status = 'replaced', decided_at = ? WHERE factory_id = ? AND status = 'waiting' AND item_id IS NULL",
        now(),
        factoryId,
      );
    for (const p of result.proposals ?? [])
      this.run(
        "INSERT INTO rules_proposals (check_id, factory_id, repo, field, value, evidence, strength, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        factoryId,
        p.repo,
        p.field,
        JSON.stringify(p.value),
        JSON.stringify(p.evidence),
        p.strength,
        p.status,
        now(),
      );
    this.changed();
  }

  /** A rule the Foreman of a Work Item proposes; it takes the place of its earlier one for the same field. */
  propose(
    factoryId: number,
    itemId: number,
    rule: Rule & { reason: string },
  ): void {
    this.run(
      `UPDATE rules_proposals SET status = 'replaced', decided_at = ?
       WHERE factory_id = ? AND repo = ? AND field = ? AND status = 'waiting' AND item_id IS NOT NULL`,
      now(),
      factoryId,
      rule.repo,
      rule.field,
    );
    this.run(
      `INSERT INTO rules_proposals (item_id, factory_id, repo, field, value, evidence, strength, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'guess', 'waiting', ?)`,
      itemId,
      factoryId,
      rule.repo,
      rule.field,
      JSON.stringify(rule.value),
      JSON.stringify([{ note: rule.reason }]),
      now(),
    );
    this.changed();
  }

  /** The checks a stopped Nakara left running end as failed. */
  endInterrupted(factoryId: number): void {
    this.run(
      "UPDATE rules_checks SET status = 'failed', error = 'Nakara stopped during the check. Check again.', ended_at = ? WHERE factory_id = ? AND status = 'running'",
      now(),
      factoryId,
    );
  }

  /** What waits for the Operator, and what Nakara applied that can be undone. */
  open(factoryId: number): RulesProposal[] {
    return this.all<ProposalRow>(
      `SELECT ${PROPOSAL} FROM rules_proposals WHERE factory_id = ? AND status IN ('waiting', 'applied') ORDER BY repo, id`,
      factoryId,
    ).map(proposal);
  }

  /**
   * What is open of the proposals after `seen`: how many rules wait, how many
   * Nakara applied, and the last of them. Null when nothing is.
   */
  news(
    factoryId: number,
    seen: number,
  ): { last: number; at: string; waiting: number; applied: number } | null {
    const row = this.get<{
      last: number | null;
      at: string;
      waiting: number;
      applied: number;
    }>(
      `SELECT MAX(id) AS last, MAX(created_at) AS at,
              TOTAL(status = 'waiting') AS waiting, TOTAL(status = 'applied') AS applied
       FROM rules_proposals
       WHERE factory_id = ? AND status IN ('waiting', 'applied') AND id > ?`,
      factoryId,
      seen,
    );
    return row && row.last !== null
      ? {
          last: row.last,
          at: row.at,
          waiting: row.waiting,
          applied: row.applied,
        }
      : null;
  }

  /**
   * The rules nobody needs to propose again: those the Operator refused or
   * undid (declined), and those that wait.
   */
  known(
    factoryId: number,
  ): (Rule & { declined: boolean; itemId: number | null })[] {
    return this.all<ProposalRow>(
      `SELECT ${PROPOSAL} FROM rules_proposals WHERE factory_id = ? AND status IN ('waiting', 'refused', 'undone')`,
      factoryId,
    ).map((row) => {
      const { repo, field, value, status, itemId } = proposal(row);
      return { repo, field, value, declined: status !== "waiting", itemId };
    });
  }

  /** The last proposal of the factory, decided or not; 0 without any. */
  lastProposal(factoryId: number): number {
    return (
      this.get<{ id: number | null }>(
        "SELECT MAX(id) AS id FROM rules_proposals WHERE factory_id = ?",
        factoryId,
      )?.id ?? 0
    );
  }

  decide(ids: number[], status: RulesProposal["status"]): void {
    for (const id of ids)
      this.run(
        "UPDATE rules_proposals SET status = ?, decided_at = ? WHERE id = ?",
        status,
        now(),
        id,
      );
    this.changed();
  }
}
