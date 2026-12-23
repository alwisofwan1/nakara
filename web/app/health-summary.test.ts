import { describe, expect, it } from "vitest";
import { healthSummary } from "./health-summary";

const fine = {
  githubError: false,
  live: "live" as const,
  backup: { at: "2026-12-23T00:00:00Z", stale: false },
  failingChecks: 0,
};

describe("healthSummary", () => {
  it("says all is normal when nothing is wrong", () => {
    expect(healthSummary(fine)).toEqual({
      tone: "ok",
      label: "All systems normal",
    });
  });
  it("names a failed GitHub poll first", () => {
    expect(
      healthSummary({ ...fine, githubError: true, failingChecks: 2 }).label,
    ).toBe("GitHub poll failed");
  });
  it("names a lost live connection", () => {
    expect(healthSummary({ ...fine, live: "lost" })).toEqual({
      tone: "bad",
      label: "Reconnecting",
    });
  });
  it("names a missing or stale backup", () => {
    expect(
      healthSummary({ ...fine, backup: { at: null, stale: true } }).label,
    ).toBe("No backup yet");
    expect(
      healthSummary({ ...fine, backup: { at: fine.backup.at, stale: true } })
        .label,
    ).toBe("Backup stale");
  });
  it("counts failing setup checks", () => {
    expect(healthSummary({ ...fine, failingChecks: 1 }).label).toBe(
      "1 setup check fails",
    );
    expect(healthSummary({ ...fine, failingChecks: 3 }).label).toBe(
      "3 setup checks fail",
    );
  });
  it("is not bad while still connecting", () => {
    expect(healthSummary({ ...fine, live: "connecting" }).tone).toBe("ok");
  });
});
