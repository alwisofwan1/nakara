// The decisions that can be undone (docs/specs/phone-redesign-3.md, 29).
import type { Decision } from "../../app/decision-queue";
import { answerApproval, retryItem } from "../../lib/api";
import { approvalKey, stateKey } from "./needs-you";

const about = ({ factory, title }: { factory: string; title: string }) =>
  `#${factory} · ${title}`;
type Item = { factory: string; title: string };

export const approveSpec = (id: number, item: Item): Decision => ({
  key: approvalKey(id),
  doing: "Approving the Spec",
  done: "Spec approved",
  about: about(item),
  send: (options) =>
    answerApproval(id, { decision: "approve", answer: "" }, options),
});
export const sendAnswer = (
  id: number,
  answer: string,
  item: Item,
): Decision => ({
  key: approvalKey(id),
  doing: "Sending your answer",
  done: "Answer sent",
  about: about(item),
  send: (options) =>
    answerApproval(id, { decision: "answer", answer }, options),
});
export const retryRun = (itemId: number, item: Item): Decision => ({
  key: stateKey("failed", itemId),
  doing: "Retrying the run",
  done: "Run started again",
  about: about(item),
  send: (options) => retryItem(itemId, options),
});
