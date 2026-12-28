// What the one text field of a phone's Work Item thread sends
// (docs/specs/phone-redesign-3.md, behaviors 13 and 14), as a pure function.
import type { ActionCardDto } from "../../../src/web/api.ts";

export interface Purpose {
  sends: "message" | "answer" | "changes";
  /** The field's name, its placeholder and the Send button's name. */
  label: string;
  placeholder: string;
  button: string;
}

/**
 * A question takes the text as its answer. A Spec or a Pull Request takes it
 * as changes only after Request changes (`changing`), so that a plain reply
 * never rejects either.
 */
export function composerPurpose(
  card: ActionCardDto,
  changing: boolean,
): Purpose {
  if (card.kind === "question")
    return {
      sends: "answer",
      label: "Your answer",
      placeholder: card.options.length
        ? "Or write your own answer"
        : "Write your answer",
      button: "Send answer",
    };
  if (changing && (card.kind === "spec" || card.kind === "pr"))
    return {
      sends: "changes",
      label: "What should change",
      placeholder: "Say what should change",
      button: "Send changes",
    };
  return {
    sends: "message",
    label: "Message the factory",
    placeholder:
      card.kind === "failed"
        ? "Or tell the Foreman what to do"
        : "Reply to the Foreman",
    button: "Send message",
  };
}
