// The entries of an open thread's "⋯" menu on a phone (#43).

export type ThreadMenuEntry =
  | "rename"
  | "archive"
  | "unarchive"
  | "delete"
  | "details"
  | "open-page"
  | "cancel"
  | "search"
  | "new-work";

/**
 * What the menu offers: a Conversation's own actions or a Work Item's, then
 * Search and New work, which the header has no room for in a thread. Only an
 * archived Conversation can be deleted; a closed Work Item is not cancelled.
 */
export function threadMenu(at: {
  kind: "conversation" | "item";
  archived: boolean;
  closed: boolean;
}): ThreadMenuEntry[] {
  const own: ThreadMenuEntry[] =
    at.kind === "conversation"
      ? at.archived
        ? ["rename", "unarchive", "delete"]
        : ["rename", "archive"]
      : at.closed
        ? ["details", "open-page"]
        : ["details", "open-page", "cancel"];
  return [...own, "search", "new-work"];
}
