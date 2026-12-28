// What waits on the Operator, as a phone lists and decides it
// (docs/specs/phone-redesign-3.md, 20 to 28), as pure functions.
import type { InboxEntryDto, InboxKind } from "../../../src/web/api.ts";
import type { IconName } from "../../ui/icons";

export const KINDS = ["question", "spec", "pr", "failed"] as const;

/** One decision: the approval, or the Work Item in the state it is in. */
export const approvalKey = (id: number) => `approval:${id}`;
export const stateKey = (kind: InboxKind, itemId: number) =>
  `${kind}:${itemId}`;
export const entryKey = (
  entry: Pick<InboxEntryDto, "approval" | "kind" | "itemId">,
) =>
  entry.approval
    ? approvalKey(entry.approval.id)
    : stateKey(entry.kind, entry.itemId);

/** What the Operator can do about it without its thread. */
export type Way =
  | "answer"
  | "approve"
  | "merge"
  | "budget"
  | "runs"
  | "retry"
  | "thread";
export function wayOf(entry: Pick<InboxEntryDto, "kind" | "label">): Way {
  switch (entry.kind) {
    case "question":
      return "answer";
    case "spec":
      return "approve";
    case "pr":
      return "merge";
    case "failed":
      if (entry.label === "Budget exhausted") return "budget";
      if (entry.label === "Run limit reached") return "runs";
      // Any other pause has no run to start again.
      return entry.label === "Run failed" ? "retry" : "thread";
  }
}

export const entryIcon = (entry: InboxEntryDto): IconName => {
  const icons: Record<Way, IconName> = {
    answer: "message-circle-question",
    approve: "file-text",
    merge: "git-pull-request",
    budget: "coins",
    runs: "pause",
    retry: "circle-alert",
    thread: "pause",
  };
  return icons[wayOf(entry)];
};

export const entryLabel = (entry: InboxEntryDto): string =>
  ({
    question: "The Foreman asks you",
    spec: "Spec waits for approval",
    pr: "Ready to merge",
    failed: entry.label,
  })[entry.kind];

/** An agent waits on the first; the others wait only for the Operator. */
export function inOrder(entries: readonly InboxEntryDto[]) {
  const oldest = [...entries].sort(
    (a, b) => a.at.localeCompare(b.at) || a.itemId - b.itemId,
  );
  return {
    blocked: oldest.filter((entry) => entry.kind !== "pr"),
    ready: oldest.filter((entry) => entry.kind === "pr"),
  };
}
