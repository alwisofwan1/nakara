// What a rules check suggests for a factory's repositories (CONTEXT.md: Rules
// Proposal), read from a model's answer. The model names rules and points at
// evidence; Nakara decides how strong the evidence is. Text in a repository
// can say anything, so only its merged pull requests, which Nakara counts
// itself, make a rule strong enough to apply without the Operator.
import { z } from "zod";

import {
  branchFormatProblem,
  matchesFormat,
  validBaseBranch,
} from "./branch-name.ts";

export const RULE_FIELDS = [
  "meta",
  "baseBranch",
  "branchName",
  "setup",
] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

/** A merged pull request, as GitHub lists it. */
export interface MergedPr {
  number: number;
  head: string;
  base: string;
}

/** Where a rule comes from: a line of a file, or a merged pull request. */
export type Evidence =
  | { file: string; quote: string }
  | { pr: number }
  /** What Nakara counted itself. */
  | { note: string };

/**
 * strong: most merged pull requests follow it. documented: a quoted line
 * says it. guess: the model's word alone.
 */
export type Strength = "strong" | "documented" | "guess";

export type RuleValue = string | string[] | true;

export interface SuggestedRule {
  /** owner/name */
  repo: string;
  field: RuleField;
  value: RuleValue;
  evidence: Evidence[];
}

/** A tool or site the container lacks for a repository's setup or tests. */
export interface Need {
  repo: string;
  what: string;
}

const evidence = z
  .array(
    z.union([
      z.object({
        file: z.string().min(1).max(400),
        quote: z.string().min(1).max(500),
      }),
      z.object({ pr: z.number().int().positive() }),
    ]),
  )
  .max(10)
  .catch([]);
const rule = <T extends z.ZodType>(value: T) =>
  z.object({ value, evidence }).nullish().catch(null);

const answer = z.object({
  meta: z.object({ repo: z.string(), evidence }).nullish().catch(null),
  repositories: z
    .array(
      z.object({
        repo: z.string(),
        baseBranch: rule(z.string().max(200)),
        branchName: rule(z.string().max(200)),
        setup: rule(z.array(z.string().trim().min(1).max(1000)).min(1).max(20)),
        needs: z.array(z.string().trim().min(1).max(200)).max(20).catch([]),
      }),
    )
    .max(100),
});

/**
 * The rules and needs in the model's answer, for the repositories asked
 * about; a rule Nakara could not use is left out. Null when it is no answer.
 */
export function readSuggestions(
  json: unknown,
  repositories: readonly string[],
): { rules: SuggestedRule[]; needs: Need[] } | null {
  const parsed = answer.safeParse(json);
  if (!parsed.success) return null;
  const known = (repo: string) =>
    repositories.find((r) => r.toLowerCase() === repo.toLowerCase());
  const rules: SuggestedRule[] = [];
  const needs: Need[] = [];
  const { meta } = parsed.data;
  const metaRepo = meta && known(meta.repo);
  if (metaRepo && repositories.length > 1)
    rules.push({
      repo: metaRepo,
      field: "meta",
      value: true,
      evidence: meta.evidence,
    });
  const seen = new Set<string>();
  for (const r of parsed.data.repositories) {
    const repo = known(r.repo);
    if (!repo || seen.has(repo)) continue;
    seen.add(repo);
    if (r.baseBranch && validBaseBranch(r.baseBranch.value))
      rules.push({ repo, field: "baseBranch", ...r.baseBranch });
    if (r.branchName && !branchFormatProblem(r.branchName.value))
      rules.push({ repo, field: "branchName", ...r.branchName });
    // A command is shown as one line and approved as one.
    if (r.setup?.value.every((c) => !/[\r\n]/.test(c)))
      rules.push({ repo, field: "setup", ...r.setup });
    needs.push(...r.needs.map((what) => ({ repo, what })));
  }
  return { rules, needs };
}

const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export const sameRule = (
  a: Pick<SuggestedRule, "repo" | "field" | "value">,
  b: Pick<SuggestedRule, "repo" | "field" | "value">,
): boolean =>
  a.repo === b.repo && a.field === b.field && sameValue(a.value, b.value);

/** What the Foreman needs to propose a rule: the rules now, and those it need not propose. */
export interface RuleState {
  repositories: ({ slug: string } & {
    [F in RuleField]?: RuleValue | undefined;
  })[];
  known: (Pick<SuggestedRule, "repo" | "field" | "value"> & {
    /** The Operator refused or undid it; else it waits. */
    declined: boolean;
  })[];
}

/** The rule a Foreman proposes, checked; or why it cannot be proposed. */
export function foremanRule(
  state: RuleState,
  given: { repository: string; field: RuleField; value: RuleValue },
): Pick<SuggestedRule, "repo" | "field" | "value"> | string {
  const { field, value } = given;
  const at = state.repositories.find(
    (r) => r.slug.toLowerCase() === given.repository.toLowerCase(),
  );
  if (!at)
    return `${JSON.stringify(given.repository.slice(0, 200))} is not a repository of this factory (${state.repositories.map((r) => r.slug).join(", ")}).`;
  const problem = valueProblem(field, value);
  if (problem) return problem;
  if (field === "meta" && state.repositories.length < 2)
    return "A Meta Repository holds other repositories, and this factory has only one.";
  if (sameValue(at[field], value))
    return `${at.slug} has this rule already. A work item keeps the rules it started with.`;
  const rule = { repo: at.slug, field, value };
  const known = state.known.filter((k) => sameRule(k, rule));
  if (known.some((k) => k.declined))
    return "The Operator refused this rule before. Do not propose it again.";
  if (known.length) return "This rule waits for the Operator already.";
  return rule;
}

/** Why `value` cannot be the rule `field`; the action it comes from is not typed at run time. */
function valueProblem(field: RuleField, value: unknown): string | null {
  if (field === "meta") return value === true ? null : "meta can only be true.";
  if (field === "setup")
    return Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 20 &&
      value.every(
        (c) =>
          typeof c === "string" &&
          c.trim() &&
          c.length <= 1000 &&
          !/[\r\n]/.test(c),
      )
      ? null
      : "setup needs 1 to 20 commands, each on one line.";
  if (typeof value !== "string" || value.length > 150)
    return "The rule needs a text of at most 150 characters.";
  if (field === "baseBranch")
    return validBaseBranch(value)
      ? null
      : `${JSON.stringify(value)} is not a valid git branch.`;
  const problem = branchFormatProblem(value);
  return problem && `The branch name format cannot be used: ${problem}.`;
}

/** The rule as one line of text, for the thread. */
export const ruleText = ({
  repo,
  field,
  value,
}: Pick<SuggestedRule, "repo" | "field" | "value">): string =>
  field === "meta"
    ? `${repo} is the Meta Repository`
    : `the ${{ baseBranch: "base branch", branchName: "branch name format", setup: "setup" }[field]} of ${repo} is ${[
        value,
      ]
        .flat()
        .map((v) => `\`${v}\``)
        .join(", then ")}`;

/** How many merged pull requests must exist, and which share must follow a rule, to call it strong. */
const ENOUGH = 5;
const MOST = 0.8;

/**
 * How strong a rule's evidence is, given the evidence that Nakara found to
 * exist and the repository's latest merged pull requests; with the count when
 * pull requests can show it.
 */
export function weigh(
  rule: Pick<SuggestedRule, "field" | "value">,
  found: Evidence[],
  merged: MergedPr[],
): { strength: Strength; evidence: Evidence[] } {
  const { field, value } = rule;
  const follows =
    typeof value !== "string"
      ? null
      : field === "baseBranch"
        ? merged.filter((pr) => pr.base === value)
        : merged.filter((pr) => matchesFormat(value, pr.head));
  const counted: Evidence[] = follows?.length
    ? [
        {
          note: `${follows.length} of the last ${merged.length} merged pull requests follow it`,
        },
      ]
    : [];
  const strong =
    follows !== null &&
    follows.length >= ENOUGH &&
    follows.length >= merged.length * MOST;
  return {
    strength: strong
      ? "strong"
      : found.some((e) => "file" in e)
        ? "documented"
        : "guess",
    evidence: [...counted, ...found],
  };
}

/** Whether `text` has the quoted words, however its lines wrap. */
export function hasQuote(text: string, quote: string): boolean {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const wanted = flat(quote);
  // A word or two is on any page and shows nothing.
  return wanted.length >= 8 && flat(text).includes(wanted);
}
