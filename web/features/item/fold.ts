/** How many of the newest rows a long thread keeps open in the panel. */
export const FOLD_KEEP = 20;
/** Folding fewer than this is not worth a click: show them all. */
export const FOLD_MIN = 5;

/**
 * How many of a thread's oldest rows fold behind "Show N earlier messages",
 * as Slack and cookout keep the newest replies open. None while the thread
 * is short, and none once the Operator opened them.
 */
export function foldedCount(
  total: number,
  opened: boolean,
  keep = FOLD_KEEP,
): number {
  if (opened) return 0;
  const hidden = total - keep;
  return hidden >= FOLD_MIN ? hidden : 0;
}
