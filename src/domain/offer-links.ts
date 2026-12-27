// What the entries of one offer wait for (#46), checked the same way wherever
// an offer is read: the Foreman's tool, its stored answer, the web's draft,
// and before the Work Items are made.

/** The most Work Items one offer may hold. */
export const MAX_OFFERED = 8;

/** 1-based positions; 1 is the offer's first entry. Absent: the entry before. */
export type OfferLinks = { waitsFor?: number[] | undefined };

/**
 * What each entry after the first waits for, as positions in the offer. An
 * entry may name only earlier ones, so a valid offer has no cycle, and making
 * its Work Items in order finds every dependency made.
 */
export function offerWaits(
  /** Entry 2 and later. */
  rest: readonly { waitsFor?: unknown }[],
): { ok: true; waits: number[][] } | { ok: false; reason: string } {
  const refuse = (reason: string) => ({ ok: false, reason }) as const;
  if (rest.length >= MAX_OFFERED)
    return refuse(
      `An offer holds at most ${MAX_OFFERED} Work Items; this one has ${rest.length + 1}.`,
    );
  const waits: number[][] = [];
  for (const [index, { waitsFor }] of rest.entries()) {
    const position = index + 2;
    if (waitsFor === undefined) {
      waits.push([position - 1]);
      continue;
    }
    const wrong = (what: string) =>
      refuse(
        `Entry ${position} cannot wait for ${what}. waitsFor lists the positions of earlier entries, 1 to ${position - 1}, each once; [] starts at once.`,
      );
    if (!Array.isArray(waitsFor)) return wrong(JSON.stringify(waitsFor));
    const list: number[] = [];
    for (const value of waitsFor as unknown[]) {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value >= position
      )
        return wrong(
          value === position ? `itself (${position})` : JSON.stringify(value),
        );
      if (list.includes(value)) return wrong(`entry ${value} twice`);
      list.push(value);
    }
    waits.push(list);
  }
  return { ok: true, waits };
}
