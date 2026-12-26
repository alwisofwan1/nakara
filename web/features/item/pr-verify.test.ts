import { describe, expect, it } from "vitest";
import type { ItemDetailDto } from "../../../src/web/api.ts";
import { prVerifyLine } from "./pr-verify";

type Verify = NonNullable<ItemDetailDto["verify"]>;

const verify = (over: Partial<Verify>): Verify => ({
  status: "passed",
  repo: "acme/widgets",
  head: "1a2b3c4",
  ci: false,
  failed: null,
  reason: null,
  runId: 1,
  rerunning: false,
  ...over,
});

describe("prVerifyLine", () => {
  it("shows a passed verify with the head it ran on, in the handoff tone", () => {
    expect(prVerifyLine(verify({ status: "passed", head: "1a2b3c4" }))).toEqual(
      {
        tone: "handoff",
        text: "Nakara verify passed on",
        code: "1a2b3c4",
      },
    );
  });

  it("names the failed command, in the bad tone", () => {
    expect(
      prVerifyLine(verify({ status: "failed", failed: "npm test" })),
    ).toEqual({ tone: "bad", text: "Nakara verify failed:", code: "npm test" });
  });

  it("names CI when the result is the pull request's own", () => {
    expect(prVerifyLine(verify({ ci: true }))?.text).toBe("CI passed on");
    expect(
      prVerifyLine(verify({ ci: true, status: "failed", failed: "e2e" })),
    ).toEqual({ tone: "bad", text: "CI failed:", code: "e2e" });
  });

  it("falls back to 'a command' when the failed command is unknown", () => {
    expect(prVerifyLine(verify({ status: "failed", failed: null }))?.code).toBe(
      "a command",
    );
  });

  it("says verify could not run, in the attention tone", () => {
    expect(
      prVerifyLine(verify({ status: "error", reason: "No runner" })),
    ).toEqual({
      tone: "attention",
      text: "Nakara verify could not run",
      code: null,
    });
  });

  it("shows nothing without a verify", () => {
    expect(prVerifyLine(null)).toBeNull();
  });
});
