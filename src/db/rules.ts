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
}

type NewProposal = Omit<RulesProposal, "id">;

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

const PROPOSAL = "id, repo, field, value, evidence, strength, status";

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

  /** End a check; its proposals take the place of those that still waited. */
  finish(
    id: number,
    factoryId: number,
    result: {
      costUsd: number;
      error?: string | undefined;
      needs?: Need[] | undefined;
      proposals?: NewProposal[] | undefined;
    },
  ): void {
    this.run(
      "UPDATE rules_checks SET status = ?, error = ?, needs = ?, cost_usd = ?, ended_at = ? WHERE id = ?",
      result.error === undefined ? "done" : "failed",
      result.error ?? null,
      JSON.stringify(result.needs ?? []),
      result.costUsd,
      now(),
      id,
    );
    if (result.error === undefined)
      this.run(
        "UPDATE rules_proposals SET status = 'replaced', decided_at = ? WHERE factory_id = ? AND status = 'waiting'",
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
   * What the checks after `seen` left open: how many rules wait, how many
   * Nakara applied, and the last of those checks. Null when nothing is open.
   */
  news(
    factoryId: number,
    seen: number,
  ): { check: number; at: string; waiting: number; applied: number } | null {
    const row = this.get<{
      check_id: number | null;
      at: string;
      waiting: number;
      applied: number;
    }>(
      `SELECT MAX(check_id) AS check_id, MAX(created_at) AS at,
              TOTAL(status = 'waiting') AS waiting, TOTAL(status = 'applied') AS applied
       FROM rules_proposals
       WHERE factory_id = ? AND status IN ('waiting', 'applied') AND check_id > ?`,
      factoryId,
      seen,
    );
    return row && row.check_id !== null
      ? {
          check: row.check_id,
          at: row.at,
          waiting: row.waiting,
          applied: row.applied,
        }
      : null;
  }

  /** Whether the Operator refused or undid this same rule before. */
  declined(
    factoryId: number,
    rule: Pick<RulesProposal, "repo" | "field" | "value">,
  ): boolean {
    return Boolean(
      this.get(
        "SELECT id FROM rules_proposals WHERE factory_id = ? AND repo = ? AND field = ? AND value = ? AND status IN ('refused', 'undone') LIMIT 1",
        factoryId,
        rule.repo,
        rule.field,
        JSON.stringify(rule.value),
      ),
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
