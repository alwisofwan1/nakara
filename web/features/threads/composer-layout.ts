// The phone composer's shape (#43), as pure functions tested beside this file.

/**
 * The list's composer: its full form (Ask or New work, and a button row), or
 * one row. New work keeps the form open, so its mode stays visible.
 */
export const composerExpanded = (at: {
  focused: boolean;
  text: string;
  files: number;
  mode: "ask" | "work";
}): boolean =>
  at.focused || at.text !== "" || at.files > 0 || at.mode === "work";

/**
 * Whether the buttons stand under the text: from the second line on. The text
 * gets wider once they do, so it stays that way until it is shorter than
 * `wrapsFrom`, the length that wrapped in one row; else it would flip back and
 * forth.
 */
export const composerTall = (at: {
  text: string;
  wrapsFrom: number | null;
}): boolean =>
  at.text.includes("\n") ||
  (at.text !== "" && at.wrapsFrom !== null && at.text.length >= at.wrapsFrom);

/** The "+ Work Item" chip over a thread's composer. */
export const workChip = (at: {
  answering: boolean;
  pending: boolean;
  keyboardOpen: boolean;
}): "hidden" | "disabled" | "enabled" =>
  at.keyboardOpen
    ? "hidden"
    : at.answering || at.pending
      ? "disabled"
      : "enabled";
