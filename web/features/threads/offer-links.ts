// How the draft card shows what each entry of an offer waits for (#46). The
// server checks every offer again (src/domain/offer-links.ts).

/**
 * The positions entry `position` (1 is the first) waits for. An offer from
 * before #46 names none: its entries each wait for the one just above.
 */
export const waitsOf = (
  position: number,
  entry: { waitsFor?: readonly number[] | undefined },
): readonly number[] =>
  position === 1 ? [] : (entry.waitsFor ?? [position - 1]);

/** "Starts at once", or "Waits for 1. Ledger API, 3. Ledger page". */
export const waitsText = (
  waits: readonly number[],
  /** Every entry's title, the first one's first. */
  titles: readonly string[],
): string =>
  waits.length === 0
    ? "Starts at once"
    : `Waits for ${waits.map((p) => `${p}. ${titles[p - 1]?.trim() || "(no title)"}`).join(", ")}`;

/** What the draft says below its list. */
export function draftNote(
  linked: readonly { waitsFor?: readonly number[] | undefined }[],
): string {
  if (linked.length === 0)
    return "The request links back to this Conversation.";
  const atOnce =
    1 + linked.filter((e, i) => waitsOf(i + 2, e).length === 0).length;
  return `Each request links back to this Conversation. A waiting Work Item starts no run until every one it waits for merges its pull request.${atOnce > 1 ? ` The ${atOnce} that start at once share the run slots and the Daily Budget with all other work.` : ""}`;
}
