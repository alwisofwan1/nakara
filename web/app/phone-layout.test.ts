import { describe, expect, it } from "vitest";
import {
  configureMark,
  healthInThread,
  keyboardOpen,
  navCount,
  showBottomNav,
  showFilterCounts,
} from "./phone-layout";

describe("showBottomNav", () => {
  const at = { factoryPage: true, threadOpen: false, keyboardOpen: false };
  it("shows on a factory's pages", () => {
    expect(showBottomNav(at)).toBe(true);
  });
  it("hides elsewhere, in a thread, and over the keyboard", () => {
    expect(showBottomNav({ ...at, factoryPage: false })).toBe(false);
    expect(showBottomNav({ ...at, threadOpen: true })).toBe(false);
    expect(showBottomNav({ ...at, keyboardOpen: true })).toBe(false);
  });
});

describe("keyboardOpen", () => {
  it("needs a field with focus and more than 120px gone", () => {
    const at = { editing: true, visibleHeight: 544, fullHeight: 844 };
    expect(keyboardOpen(at)).toBe(true);
    expect(keyboardOpen({ ...at, editing: false })).toBe(false);
    // A browser's address bar takes less.
    expect(keyboardOpen({ ...at, visibleHeight: 724 })).toBe(false);
    expect(keyboardOpen({ ...at, visibleHeight: 723 })).toBe(true);
  });
});

describe("navCount", () => {
  it("shows a count, but not 0 or an unknown one", () => {
    expect(navCount(6)).toBe(6);
    expect(navCount(0)).toBeUndefined();
    expect(navCount(undefined)).toBeUndefined();
  });
});

describe("healthInThread", () => {
  it("shows a problem only", () => {
    expect(healthInThread("bad")).toBe(true);
    expect(healthInThread("ok")).toBe(false);
    expect(healthInThread("idle")).toBe(false);
  });
});

describe("showFilterCounts", () => {
  it("shows every count from 390px with at most 7 digits", () => {
    expect(showFilterCounts({ width: 390, digits: 7 })).toBe(true);
    expect(showFilterCounts({ width: 389, digits: 4 })).toBe(false);
    expect(showFilterCounts({ width: 390, digits: 8 })).toBe(false);
  });
});

describe("configureMark", () => {
  it("marks Configure on its own pages and counts problems", () => {
    expect(configureMark({ configPage: true, problems: 2 })).toEqual({
      current: true,
      count: 2,
    });
    expect(configureMark({ configPage: false, problems: 0 })).toEqual({
      current: false,
      count: undefined,
    });
  });
});
