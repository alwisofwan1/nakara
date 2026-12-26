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
