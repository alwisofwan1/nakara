import type { ItemDetailDto, Tone } from "../../../src/web/api.ts";

/** The PR card's line for Nakara's own verify of the PR head (#95). */
export interface PrVerifyLine {
  tone: Tone;
  text: string;
  /** Shown in monospace after the text: the head it passed on, or the failed command. */
  code: string | null;
}

/** The line to show under the PR summary, or null to show none. */
export function prVerifyLine(
  verify: ItemDetailDto["verify"],
): PrVerifyLine | null {
  if (!verify) return null;
  switch (verify.status) {
    case "passed":
      return {
        tone: "handoff",
        text: verify.ci ? "CI passed on" : "Nakara verify passed on",
        code: verify.head,
      };
    case "failed":
      return {
        tone: "bad",
        text: verify.ci ? "CI failed:" : "Nakara verify failed:",
        code: verify.failed ?? "a command",
      };
    case "error":
      return {
        tone: "attention",
        text: "Nakara verify could not run",
        code: null,
      };
  }
}
