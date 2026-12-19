// Reading a Conversation (#183, slice 4): where the "New" line goes, and how
// far the open panel marks it read.

interface Message {
  id: number;
  author: string;
}

/**
 * The message the "New" line sits above: the first one after the read mark
 * the panel opened with that the Operator did not write. Undefined: no line.
 */
export function newLineBefore(
  messages: readonly Message[],
  readAtOpen: number | undefined,
): number | undefined {
  if (readAtOpen === undefined) return undefined;
  return messages.find((m) => m.id > readAtOpen && m.author !== "operator")?.id;
}

/** The message to mark read up to, or undefined when nothing new is shown. */
export function readUpTo(
  messages: readonly Message[],
  readMessageId: number,
): number | undefined {
  const last = messages.at(-1)?.id;
  return last !== undefined && last > readMessageId ? last : undefined;
}
