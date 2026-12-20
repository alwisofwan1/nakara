// A Conversation as text (#180): what a Work Item made from it carries, and
// what an earlier Conversation reads as for the Foreman (#184).
import type { Store } from "../db.ts";
import { fileName } from "../runner/attachments.ts";

/** The most of a Conversation a Work Item made from it carries (#180). */
export const TRANSCRIPT_CHARS = 16_000;

/**
 * A Conversation as its Work Item's Foreman reads it (#180): who said what,
 * oldest first, cut from the oldest end to TRANSCRIPT_CHARS.
 */
export function transcript(
  store: Store,
  conversationId: number,
  chars = TRANSCRIPT_CHARS,
): string {
  const slugs = new Map(
    store.repos.factories.factories().map((f) => [f.id, f.slug]),
  );
  const messages = store.repos.conversations.messages(conversationId);
  // Each message names its files (#182); the Work Item has them in .nakara-attachments.
  const files = store.repos.conversationFiles.ofMessages(
    messages.filter((m) => m.author === "operator").map((m) => m.id),
  );
  const lines = messages.map((m) => {
    const who =
      m.author === "operator"
        ? "Operator"
        : m.author === "foreman"
          ? `Foreman${m.factory_id === null ? "" : ` of #${slugs.get(m.factory_id) ?? ""}`}`
          : "Nakara";
    const attached = (files.get(m.id) ?? []).map(
      (f) =>
        `[Attached ${f.kind === "image" ? "image" : "file"}: ${fileName(f.id, f.name)}]`,
    );
    return [`**${who}:** ${m.body}`, ...attached].join("\n");
  });
  const kept: string[] = [];
  let size = 0;
  for (const line of lines.reverse()) {
    if (size + line.length > chars) break;
    kept.unshift(line);
    size += line.length + 2;
  }
  // Even one message too long for the cap keeps its newest end.
  if (!kept.length && lines[0]) kept.push(lines[0].slice(-chars));
  const left = lines.length - kept.length;
  return [
    ...(left > 0 ? [`(${left} earlier messages left out)`] : []),
    ...kept,
  ].join("\n\n");
}
