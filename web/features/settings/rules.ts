import type { Proposal } from "./rules-section";

export const FIELD_LABEL: Record<Proposal["field"], string> = {
  meta: "Meta Repository",
  baseBranch: "Base branch",
  branchName: "Branch name",
  setup: "Setup",
};

export const STRENGTH: Record<Proposal["strength"], string> = {
  strong: "Strong evidence",
  documented: "Documented",
  guess: "Guess",
};

/** What the rule sets, one command per line. */
export const valueText = ({
  field,
  value,
}: Pick<Proposal, "field" | "value">) =>
  field === "meta"
    ? "Holds the other repositories inside its folder"
    : Array.isArray(value)
      ? value.join("\n")
      : String(value);

export const evidenceText = (e: Proposal["evidence"][number]): string =>
  "note" in e
    ? e.note
    : "pr" in e
      ? `Pull request #${e.pr}`
      : `${e.file}: “${e.quote}”`;
