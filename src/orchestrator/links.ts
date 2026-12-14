// Linked Work Items (#148): a Work Item that waits for another starts no Run
// until that one's Pull Request merges. Each pump tells the waiting Work
// Items whose other merged (dependency_merged) or closed without merging
// (dependency_closed), once, and so wakes their Foreman.
import type { Store } from "../db.ts";
import type { Logger } from "../telemetry/log.ts";

/** Record the Event each due link owes, and let its Work Item go on. */
export function deliverLinks(store: Store, log?: Logger): void {
  for (const due of store.repos.items.linksDue()) {
    const other = store.item(due.otherId);
    if (!other) continue;
    const label = `${store.repos.factories.factoryById(other.factory_id)?.slug ?? "factory"} #${other.id}`;
    store.transaction(() => {
      store.addEvent(due.itemId, due.kind, {
        waitsFor: other.id,
        label,
        ...(other.pr_url && due.kind === "dependency_merged"
          ? { prUrl: other.pr_url }
          : {}),
      });
      // Merged: it no longer waits. Closed: its Foreman asks the Operator.
      if (due.kind === "dependency_merged")
        store.updateItem(due.itemId, { status: "active" });
    });
    log?.info("link.due", {
      item_id: due.itemId,
      waits_for: other.id,
      kind: due.kind,
    });
  }
}
