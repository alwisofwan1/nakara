import type { ItemDetailDto } from "../../../src/web/api.ts";

// How the UI names and shows the links of a Work Item (#148, #46).

type LinkedItem = ItemDetailDto["links"]["waitsFor"][number];
type Named = Pick<LinkedItem, "id" | "factory">;

/** "ledger #7", or what is left to say of one that no longer exists. */
export const linkName = (link: Named): string =>
  link.factory !== null
    ? `${link.factory} #${link.id}`
    : link.id === 0
      ? "a Work Item lost in a rollback"
      : `deleted Work Item #${link.id}`;

/** One that no longer exists has no page to link to. */
export const hasPage = (link: Named): boolean => link.factory !== null;

export type LinkState = "merged" | "not merged yet" | "closed without merging";

export const linkState = (
  link: Pick<LinkedItem, "merged" | "stage">,
): LinkState =>
  link.merged
    ? "merged"
    : link.stage === "complete" || link.stage === "cancelled"
      ? "closed without merging"
      : "not merged yet";

/** Go on without it is offered for each one that closed without merging. */
export const canGoOnWithout = (
  link: Pick<LinkedItem, "merged" | "stage">,
): boolean => linkState(link) === "closed without merging";

/** The state after a link's name in the header's facts; null hides it for one still to merge. */
export function linkFactState(
  link: Pick<LinkedItem, "merged" | "stage">,
): LinkState | null {
  const state = linkState(link);
  return state === "not merged yet" ? null : state;
}

/** Properties lists what the item waits for only when there is something. */
export const showsWaitsFor = (waitsFor: readonly unknown[]): boolean =>
  waitsFor.length > 0;

/** The waiting note's first line; null hides the note. */
export function waitingText(
  item: { closed: boolean },
  waitsFor: readonly Pick<LinkedItem, "merged" | "stage">[],
): string | null {
  const left = waitsFor.filter((link) => !link.merged);
  if (item.closed || left.length === 0) return null;
  const stuck = left.filter(canGoOnWithout).length;
  if (stuck)
    return waitsFor.length === 1
      ? "The Work Item this one waits for closed without merging, so I can't start. Go on without it, or cancel this one."
      : `${stuck === 1 ? "One Work Item" : `${stuck} Work Items`} this one waits for closed without merging, so I can't start. Go on without ${stuck === 1 ? "it" : "each of them"}, or cancel this one.`;
  return waitsFor.length === 1
    ? "Waiting for this Work Item. I start when its PR merges."
    : "Waiting for these Work Items. I start when the PR of each has merged.";
}

/**
 * The thread list's tag: "Waits for ledger #7 and 2 more". Null hides it:
 * nothing to wait for, or one closed and the list says it needs you.
 */
export function waitsForTag(
  waitsFor: readonly (Named & { closed: boolean })[],
): string | null {
  const [first, ...more] = waitsFor;
  if (!first || waitsFor.some((link) => link.closed)) return null;
  return `Waits for ${linkName(first)}${more.length ? ` and ${more.length} more` : ""}`;
}

/** The live dot pulses for a run that runs, not for one that waits for a slot. */
export const isLive = (agent: { running: boolean; queued: boolean }) =>
  agent.running && !agent.queued;

/** "Queued" in the thread list: its run waits for a slot, and nothing holds it. */
export const isQueued = (item: {
  agent: { queued: boolean };
  waitsFor: readonly unknown[];
  needsYou: { kind: string };
}): boolean =>
  item.agent.queued &&
  item.waitsFor.length === 0 &&
  item.needsYou.kind === "none";
