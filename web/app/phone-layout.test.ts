import { describe, expect, it } from "vitest";
import {
  configureMark,
  healthInThread,
  keyboardOpen,
  navCount,
  screenWithoutKeyboard,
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

describe("screenWithoutKeyboard", () => {
  const upright = { width: 390, height: 750, guessed: false };
  const typing = { was: upright, keyboardOpen: true, editing: true };
  const over = (height: number, visibleHeight: number) =>
    keyboardOpen({ editing: true, visibleHeight, fullHeight: height });

  it("is the greatest height seen at a width", () => {
    expect(
      screenWithoutKeyboard({ ...typing, width: 390, height: 450 }),
    ).toEqual(upright);
    expect(
      screenWithoutKeyboard({ ...typing, width: 390, height: 790 }).height,
    ).toBe(790);
    // Another width without a keyboard starts anew.
    expect(
      screenWithoutKeyboard({
        ...typing,
        keyboardOpen: false,
        width: 844,
        height: 340,
      }),
    ).toEqual({ width: 844, height: 340, guessed: false });
  });

  it("still tells the keyboard once the phone is turned, both ways", () => {
    const side = screenWithoutKeyboard({ ...typing, width: 844, height: 170 });
    expect(side.guessed).toBe(true);
    expect(over(side.height, 170)).toBe(true);
    // The keyboard closes with the field still focused.
    const closed = screenWithoutKeyboard({
      ...typing,
      was: side,
      width: 844,
      height: 340,
    });
    expect(closed).toEqual({ width: 844, height: 340, guessed: false });
    const back = screenWithoutKeyboard({
      ...typing,
      was: side,
      width: 390,
      height: 450,
    });
    expect(over(back.height, 450)).toBe(true);
    expect(over(back.height, 750)).toBe(false);
  });

  it("drops its guess when the typing ends", () => {
    const side = screenWithoutKeyboard({ ...typing, width: 844, height: 170 });
    expect(
      screenWithoutKeyboard({
        ...typing,
        was: side,
        editing: false,
        width: 844,
        height: 170,
      }),
    ).toEqual({ width: 844, height: 170, guessed: false });
  });

  it("keeps the height of a window that only gets wider", () => {
    expect(
      screenWithoutKeyboard({ ...typing, width: 420, height: 450 }).height,
    ).toBe(750);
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
