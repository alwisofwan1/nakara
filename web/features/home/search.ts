/** The Conversation open in the panel beside Home's feed. */
export type HomeSearch = { conversation?: number };

export const conversationSearch = (
  raw: Record<string, unknown>,
): HomeSearch => {
  const id = Number(raw.conversation);
  return Number.isInteger(id) && id > 0 ? { conversation: id } : {};
};
