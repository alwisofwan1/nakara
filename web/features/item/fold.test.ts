import { describe, expect, it } from "vitest";
import { FOLD_KEEP, FOLD_MIN, foldedCount } from "./fold";

describe("foldedCount", () => {
  it("folds nothing in a short thread", () => {
    expect(foldedCount(FOLD_KEEP, false)).toBe(0);
    expect(foldedCount(FOLD_KEEP + FOLD_MIN - 1, false)).toBe(0);
  });
  it("folds the oldest rows past the kept ones", () => {
    expect(foldedCount(FOLD_KEEP + FOLD_MIN, false)).toBe(FOLD_MIN);
    expect(foldedCount(60, false)).toBe(60 - FOLD_KEEP);
  });
  it("folds nothing once opened", () => {
    expect(foldedCount(60, true)).toBe(0);
  });
});
