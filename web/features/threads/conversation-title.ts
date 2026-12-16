// Renaming a Conversation from its thread header (#183).

/** The stored title's limit (TITLE_LENGTH on the server). */
export const RENAME_LENGTH = 120;

/**
 * What a rename saves: the trimmed value, or null when it is empty,
 * unchanged, or longer than the stored title may be. Null saves nothing.
 */
export function renameTo(draft: string, current: string): string | null {
  const title = draft.trim();
  if (!title || title === current || title.length > RENAME_LENGTH) return null;
  return title;
}

/** What a key in the rename field does. */
export type RenameKey =
  | { action: "save"; title: string }
  | { action: "cancel" }
  | { action: "type" };

/**
 * Enter saves the new title, or closes the field when there is nothing to
 * save; Escape cancels; any other key types.
 */
export function renameKey(
  key: string,
  draft: string,
  current: string,
): RenameKey {
  if (key === "Escape") return { action: "cancel" };
  if (key !== "Enter") return { action: "type" };
  const title = renameTo(draft, current);
  return title === null ? { action: "cancel" } : { action: "save", title };
}
