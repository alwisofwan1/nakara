import type { QueryClient } from "@tanstack/react-query";
import type { ChangeEvent } from "../../src/web/api.ts";

// Status changes also cover run writes and definition reloads, which the
// agents and automations pages read, and new items, which add requesters
// to the New work form, and instance settings, which live in kv.
const QUERY_KEYS: Record<ChangeEvent["type"], string[]> = {
  status: [
    "status",
    "automations",
    "agents",
    "new-work",
    "settings",
    "harness-logins",
    "inbox",
  ],
  // The blueprint counts runs, and the stages items move through.
  runs: ["runs", "blueprint"],
  // A Conversation shows its Work Items live (#180).
  items: ["items", "inbox", "blueprint", "conversation", "timeline"],
  // A run page shows its siblings and the item's revision budget, so any run
  // or item change refreshes it. An item change can also move its PR's checks.
  run: ["runs"],
  item: ["runs", "pr", "conversation"],
  // A factory's Settings page lists its definition's history.
  definition: ["definition", "factories"],
  creation: ["creation"],
  // The New work form starts from the factory's budget and Spec rule. The
  // Inbox and its badge show a rules check's news.
  factories: ["factories", "new-work", "inbox", "status"],
  // A factory's Threads feed and Home list Conversations beside Work Items.
  // Titles, new and deleted Conversations also change what ⌘K finds.
  conversations: ["conversations", "timeline", "conversation-search"],
  conversation: ["conversation"],
};

export function invalidateChange(client: QueryClient, data: string) {
  let event: ChangeEvent;
  try {
    event = JSON.parse(data);
  } catch {
    return;
  }
  if (typeof event?.id !== "string" || !Object.hasOwn(QUERY_KEYS, event.type))
    return;
  for (const key of QUERY_KEYS[event.type])
    if (key === "timeline") refreshTimeline(client);
    else if (key === "conversation-search") refreshSearch(client);
    else void client.invalidateQueries({ queryKey: [key] });
}

/**
 * Ask ⌘K's search again (#237). Hits kept for a search that is not on screen
 * are dropped: opened again, it must not offer a deleted Conversation first.
 */
export function refreshSearch(client: QueryClient) {
  const queryKey = ["conversation-search"];
  client.removeQueries({ queryKey, type: "inactive" });
  void client.invalidateQueries({ queryKey });
}

/** Per client: a timeline refresh running, and whether a change came meanwhile. */
const timelines = new WeakMap<QueryClient, { again: boolean }>();

/**
 * Refresh the feed's timeline (#234) without cancelling one under way: it
 * refetches every loaded page in turn, so changes in quick succession would
 * otherwise keep restarting it and nothing would ever show. A change that
 * comes meanwhile refreshes once more when it ends.
 */
function refreshTimeline(client: QueryClient) {
  const running = timelines.get(client);
  if (running) {
    running.again = true;
    return;
  }
  const state = { again: false };
  timelines.set(client, state);
  void client
    .invalidateQueries({ queryKey: ["timeline"] }, { cancelRefetch: false })
    .finally(() => {
      timelines.delete(client);
      if (state.again) refreshTimeline(client);
    });
}

/** On every (re)connect: changes may have been missed while offline, so refetch all live data. */
export function revalidateLive(client: QueryClient) {
  refreshSearch(client);
  for (const queryKey of [
    ["status"],
    ["runs"],
    ["items"],
    ["inbox"],
    ["blueprint"],
    ["creation"],
    ["factories"],
    ["conversations"],
    ["conversation"],
    ["timeline"],
  ])
    void client.invalidateQueries({ queryKey });
}
