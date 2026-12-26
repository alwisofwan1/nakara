import type { ConversationEntryDto } from "../../../src/web/api.ts";

/**
 * Whether the thread's newest entry is the Foreman saying this very ask, as
 * it does for each question and Spec: the ask card under it then holds only
 * the answer, not the same text again.
 */
export function saidAbove(
  conversation: readonly ConversationEntryDto[],
  prompt: string,
): boolean {
  const last = conversation.at(-1);
  const asked = prompt.trim();
  return (
    asked !== "" &&
    last?.kind === "message" &&
    last.author === "factory" &&
    !last.routed &&
    last.body.trim().endsWith(asked)
  );
}
