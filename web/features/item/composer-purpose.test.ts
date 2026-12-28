import { describe, expect, it } from "vitest";
import type { ActionCardDto } from "../../../src/web/api.ts";
import { composerPurpose } from "./composer-purpose";

const card = (kind: ActionCardDto["kind"], options: string[] = []) =>
  ({ kind, options }) as unknown as ActionCardDto;

describe("composerPurpose", () => {
  it("answers a question, with or without suggestions", () => {
    expect(composerPurpose(card("question"), false)).toMatchObject({
      sends: "answer",
      label: "Your answer",
      placeholder: "Write your answer",
      button: "Send answer",
    });
    expect(composerPurpose(card("question", ["Yes"]), false).placeholder).toBe(
      "Or write your own answer",
    );
  });

  it("sends changes only after Request changes", () => {
    for (const kind of ["spec", "pr"] as const) {
      expect(composerPurpose(card(kind), false).sends).toBe("message");
      expect(composerPurpose(card(kind), true)).toMatchObject({
        sends: "changes",
        button: "Send changes",
      });
    }
  });

  it("sends a message in every other state, also when changes were asked before", () => {
    for (const kind of ["live", "failed", "complete"] as const)
      for (const changing of [false, true])
        expect(composerPurpose(card(kind), changing).sends).toBe("message");
  });
});
