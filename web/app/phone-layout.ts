// What the phone layout shows and hides (#43), as pure functions: each case is
// tested beside this file. The breakpoint itself lives in the CSS.
import type { Tone } from "./health-summary";

/** The bottom navigation: a factory's pages, without a thread or a keyboard. */
export const showBottomNav = (at: {
  factoryPage: boolean;
  threadOpen: boolean;
  keyboardOpen: boolean;
}): boolean => at.factoryPage && !at.threadOpen && !at.keyboardOpen;

/** Browser bars that hide or show move less than this; a keyboard, more. */
const KEYBOARD_PX = 120;

/** The on-screen keyboard: a field has focus and much of the height is gone. */
export const keyboardOpen = (at: {
  editing: boolean;
  visibleHeight: number;
  fullHeight: number;
}): boolean => at.editing && at.fullHeight - at.visibleHeight > KEYBOARD_PX;

/** A screen's width, and its height without a keyboard. */
export interface Screen {
  width: number;
  height: number;
  /** Turned with the keyboard open: its full height was not seen yet. */
  guessed: boolean;
}

/** Of a phone's long or short side, what its system and browser bars leave. */
const BETWEEN_BARS = 0.85;

/**
 * The screen without its keyboard: the greatest height seen at this width.
 * Turned while the keyboard is open, a phone shows the new width's full height
 * only once the keyboard closes; until then it is about the old width. A guess
 * ends with the typing, as does the keyboard.
 */
export const screenWithoutKeyboard = (at: {
  was: Screen;
  keyboardOpen: boolean;
  editing: boolean;
  width: number;
  /** The greatest height the browser reports now. */
  height: number;
}): Screen => {
  const { was, width, height } = at;
  let least = was.width === width ? was.height : 0;
  let guessed = was.guessed;
  if (was.width !== width && at.keyboardOpen) {
    // Turned, or only another width, such as a window's.
    const turned = Math.abs(was.height / width - 1) < 0.3;
    least = turned ? was.width * BETWEEN_BARS : was.height;
    guessed = true;
  }
  if (guessed && !at.editing) least = 0;
  return {
    width,
    height: Math.max(least, height),
    guessed: guessed && least > height,
  };
};

/** A page's count in the navigation; nothing for 0 or not yet known. */
export const navCount = (count: number | undefined): number | undefined =>
  count || undefined;

/** An open thread shows the health button only while something is wrong. */
export const healthInThread = (tone: Tone): boolean => tone === "bad";

/** Every filter's count, or (narrow, or many digits) only the selected one's. */
export const showFilterCounts = (at: {
  width: number;
  digits: number;
}): boolean => at.width >= 390 && at.digits <= 7;

/** The Configure button: marked on its own pages, with its problems' count. */
export const configureMark = (at: {
  configPage: boolean;
  problems: number;
}): { current: boolean; count: number | undefined } => ({
  current: at.configPage,
  count: at.problems > 0 ? at.problems : undefined,
});
