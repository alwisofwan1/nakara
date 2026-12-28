import { describe, expect, it } from "vitest";
import type { InboxEntryDto } from "../../../src/web/api.ts";
import { entryKey, inOrder, wayOf } from "./needs-you";
import { decided, outcome, pass, refused, startRound, undone } from "./round";

const entry = (
  itemId: number,
  kind: InboxEntryDto["kind"],
  at: string,
  more: Partial<InboxEntryDto> = {},
) =>
  ({ itemId, kind, at, label: "", approval: null, ...more }) as InboxEntryDto;

const spec = entry(1, "spec", "2026-12-28T03:00", {
  approval: { id: 9, prompt: "", refUrl: null, options: [] },
});
const pr = entry(2, "pr", "2026-12-28T01:00");
const failed = entry(3, "failed", "2026-12-28T02:00", { label: "Run failed" });

describe("what waits", () => {
  it("lists what holds an agent first, the oldest first", () => {
    const { blocked, ready } = inOrder([spec, pr, failed]);
    expect(blocked).toEqual([failed, spec]);
    expect(ready).toEqual([pr]);
  });

  it("tells a decision by its approval, or by the item's state", () => {
    expect([spec, pr, failed].map(entryKey)).toEqual([
      "approval:9",
      "pr:2",
      "failed:3",
    ]);
  });

  it("offers Retry only where a run failed", () => {
    const way = (label: string) => wayOf({ kind: "failed", label });
    expect(way("Run failed")).toBe("retry");
    expect(way("Budget exhausted")).toBe("budget");
    expect(way("Run limit reached")).toBe("runs");
    for (const label of ["Paused", "Linked Work Item closed", ""])
      expect(way(label)).toBe("thread");
  });
});

describe("a round of Catch up", () => {
  const words = { doing: "Approving", done: "Approved" };
  const start = startRound([failed, spec, pr]);

  it("passes only the card the Operator is on", () => {
    const next = pass(start, "failed:3");
    expect(next.at).toBe(1);
    expect(pass(next, "failed:3")).toBe(next);
  });

  it("goes back to the card whose decision was undone", () => {
    const made = pass(
      decided(pass(start, "failed:3"), "approval:9", words),
      "approval:9",
    );
    expect(made.at).toBe(2);
    expect(undone(made, "approval:9")).toMatchObject({ at: 1, decided: {} });
    // Refused, it waits again, and the Operator stays where they are.
    expect(refused(made, "approval:9")).toMatchObject({ at: 2, decided: {} });
  });

  it("ends with what was decided, skipped and new", () => {
    const made = decided(start, "approval:9", words);
    const end = outcome(made, new Set(["failed:3", "approval:9", "pr:7"]));
    expect(end.decided).toEqual([{ card: spec, ...words }]);
    // The Pull Request was decided elsewhere: it is not skipped.
    expect(end.skipped).toBe(1);
    expect(end.arrived).toBe(1);
  });
});
