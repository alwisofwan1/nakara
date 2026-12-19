// Renaming a Conversation from its thread header (#183).

/** The stored title's limit (TITLE_LENGTH on the server). */
export const RENAME_LENGTH = 120;

/**
 * What a rename saves: the trimmed value, or null when it is empty, the
 * value the field opened with, or longer than the stored title may be.
 * Null saves nothing.
 */
export function renameTo(draft: string, opened: string): string | null {
  const title = draft.trim();
  if (!title || title === opened.trim() || title.length > RENAME_LENGTH)
    return null;
  return title;
}

/** The rename field: what it shows, and the title it opened with. */
export interface RenameEdit {
  draft: string;
  /**
   * The title when the field opened. An auto-title that lands while the
   * field is open changes the live title, not this: Enter on an untouched
   * field saves nothing, so it never writes the old title back.
   */
  opened: string;
}

/** Open the rename field on the title shown now. */
export const openRename = (title: string): RenameEdit => ({
  draft: title,
  opened: title,
});

/** What a key in the rename field does. */
export type RenameKey =
  | { action: "save"; title: string }
  | { action: "cancel" }
  | { action: "type" };

/**
 * Enter saves the new title, or closes the field when there is nothing to
 * save; Escape cancels; any other key types.
 */
export function renameKey(key: string, edit: RenameEdit): RenameKey {
  if (key === "Escape") return { action: "cancel" };
  if (key !== "Enter") return { action: "type" };
  const title = renameTo(edit.draft, edit.opened);
  return title === null ? { action: "cancel" } : { action: "save", title };
}
