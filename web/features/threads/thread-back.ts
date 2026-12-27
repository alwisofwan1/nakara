import type { HistoryState } from "@tanstack/react-router";

const PAGES = {
  threads: { to: "/f/$slug/threads", label: "Back to Threads" },
  activity: { to: "/f/$slug/activity", label: "Back to Activity" },
  automations: { to: "/f/$slug/automations", label: "Back to Automations" },
} as const;

/**
 * Where a phone's thread goes back to (#44): the page whose row opened it, as
 * the history entry says, with the search it had. Anything else is Threads.
 */
export function threadBack(state: Pick<HistoryState, "from" | "search">): {
  to: (typeof PAGES)[keyof typeof PAGES]["to"];
  label: string;
  search: Record<string, unknown>;
} {
  const { from, search } = state;
  if (from !== "activity" && from !== "automations")
    return { ...PAGES.threads, search: {} };
  return {
    ...PAGES[from],
    search: search !== null && typeof search === "object" ? search : {},
  };
}
