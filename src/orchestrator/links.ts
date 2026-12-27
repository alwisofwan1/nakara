// Linked Work Items (#148, #46): a Work Item that waits for others starts no
// Run until the Pull Request of each has merged. Each pump tells the waiting
// Work Items which of theirs closed without merging (dependency_closed, once
// for each), and once when all have merged (dependency_merged), and so wakes
// their Foreman. What was told and released is kept on the links, written
// with the Event, so a restart or a repeated event tells nothing twice.
import { linkClosed, linkLabel, type LinkedItem, type Store } from "../db.ts";
import type { Logger } from "../telemetry/log.ts";

/** Record the Events the links owe, and let the Work Items that may start go on. */
export function deliverLinks(store: Store, log?: Logger): void {
  const items = store.repos.items;
  for (const { itemId, waitsFor, closed } of items.linksDue()) {
    for (const other of closed)
      store.transaction(() => {
        items.closedTold(itemId, other.id);
        store.addEvent(itemId, "dependency_closed", {
          waitsFor: other.id,
          label: linkLabel(other),
        });
      });
    const released = waitsFor.every((l) => l.merged);
    if (released)
      store.transaction(() => {
        items.releaseLinks(itemId);
        store.updateItem(itemId, { status: "active" });
        store.addEvent(itemId, "dependency_merged", merged(store, waitsFor));
      });
    log?.info("link.due", {
      item_id: itemId,
      waits_for: waitsFor.map((l) => l.id),
      closed: closed.map((l) => l.id),
      released,
    });
  }
}

/** `waitsFor`, the highest id, is what a rollback of migration 045 reads. */
const merged = (store: Store, waitsFor: LinkedItem[]) => ({
  waitsFor: Math.max(...waitsFor.map((l) => l.id)),
  label: waitsFor.map(linkLabel).join(", "),
  merged: waitsFor.map((l) => {
    const prUrl = store.item(l.id)?.pr_url;
    return { id: l.id, label: linkLabel(l), ...(prUrl && { prUrl }) };
  }),
});

/**
 * The Operator lets a Work Item go on without one it waits for (#148, #46):
 * its Foreman hears so, and it may start when nothing is left that has not
 * merged. Undefined when it does not wait for that one.
 */
export function goOnWithout(
  store: Store,
  itemId: number,
  otherId: number,
): { released: boolean } | undefined {
  return store.transaction(() => {
    const items = store.repos.items;
    const dropped = items.links(itemId).waitsFor.find((l) => l.id === otherId);
    const went = items.goOnWithout(itemId, otherId);
    if (!dropped || !went) return undefined;
    const name = `${linkLabel(dropped)}${dropped.title ? ` (${dropped.title})` : ""}`;
    const left = went.released
      ? []
      : items.links(itemId).waitsFor.filter((l) => !l.merged);
    const said = left.length
      ? `it still waits for ${left.map((l) => `${linkLabel(l)}${linkClosed(l) ? " (closed without merging)" : ""}`).join(", ")}, and starts no run until none of them is left.`
      : "this Work Item no longer waits: start the work.";
    if (went.released) store.updateItem(itemId, { status: "active" });
    // No closed one is left to ask about, so the Foreman's question is settled.
    if (!left.some(linkClosed)) {
      const question = store
        .approvals(itemId)
        .find((a) => a.kind === "question" && a.status === "pending");
      if (question)
        store.resolveApproval(
          question.id,
          "answered",
          `Go on without ${linkLabel(dropped)}`,
        );
    }
    store.addEvent(itemId, "human_message", {
      message: `The Operator chose to go on without ${name}: ${said}`,
    });
    return went;
  });
}
