// Linked Work Items (#148, #46): a Work Item that waits for others starts no
// Run until the Pull Request of each has merged. Each pump tells the waiting
// Work Items which of theirs closed without merging (dependency_closed, once
// for each), and once when all have merged (dependency_merged), and so wakes
// their Foreman. What was told and released is kept on the links, written
// with the Event, so a restart or a repeated event tells nothing twice.
import {
  type Approval,
  linkClosed,
  linkLabel,
  type LinkedItem,
  type Store,
} from "../db.ts";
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
    const dropped = items.waitsFor(itemId).find((l) => l.id === otherId);
    const went = items.goOnWithout(itemId, otherId);
    if (!dropped || !went) return undefined;
    const name = `${linkLabel(dropped)}${dropped.title ? ` (${dropped.title})` : ""}`;
    const left = went.released
      ? []
      : items.waitsFor(itemId).filter((l) => !l.merged);
    const said = left.length
      ? `it still waits for ${left.map((l) => `${linkLabel(l)}${linkClosed(l) ? " (closed without merging)" : ""}`).join(", ")}, and starts no run until none of them is left.`
      : "this Work Item no longer waits: start the work.";
    if (went.released) store.updateItem(itemId, { status: "active" });
    store.addEvent(itemId, "human_message", {
      message: `The Operator chose to go on without ${name}: ${said}`,
      goOnWithout: linkLabel(dropped),
    });
    // No closed one is left to ask about, so the Foreman's questions are settled.
    if (!left.some(linkClosed)) settleQuestions(store, itemId);
    return went;
  });
}

/**
 * Answer every pending question that closed dependencies caused, each with
 * the ones dropped since it was asked. The Events tell, as going on without
 * one deletes its link. A question about something else stays: an Operator's
 * message may wake the Foreman while a closed dependency holds the item.
 */
function settleQuestions(store: Store, itemId: number): void {
  const events = store.events(itemId).map((e) => {
    const payload = JSON.parse(e.payload) as Record<string, string>;
    const dropped =
      e.kind === "human_message" ? payload.goOnWithout : undefined;
    const link = e.kind === "dependency_closed" ? payload.label : dropped;
    return { ...e, dropped, link };
  });
  const labels = events.flatMap((e) => (e.link ? [e.link] : []));
  /** The Events of the turn that asked: the first handled after the question. */
  const turnOf = (question: Approval) => {
    const open = events.filter(
      (e) =>
        e.created_at <= question.created_at &&
        (e.processed_at === null || e.processed_at >= question.created_at),
    );
    const handled = open.flatMap((e) => e.processed_at ?? []).sort()[0] ?? null;
    return open.filter((e) => e.processed_at === handled);
  };
  for (const question of store.approvals(itemId)) {
    if (question.kind !== "question" || question.status !== "pending") continue;
    const turn = turnOf(question);
    const unrelated =
      turn.length > 0 &&
      !turn.some((e) => e.link) &&
      !labels.some((label) => namesLink(question.prompt, label));
    if (unrelated) continue;
    const dropped = events.flatMap((e) =>
      e.dropped && e.created_at >= question.created_at ? [e.dropped] : [],
    );
    store.resolveApproval(
      question.id,
      "answered",
      `Go on without ${dropped.join(", ")}`,
    );
  }
}

/** Whether a text names a Linked Work Item: "ledger #7", not "ledger #71" or "my-ledger #7". */
const namesLink = (text: string, label: string): boolean =>
  text
    .split(label)
    .some(
      (before, i, parts) =>
        i < parts.length - 1 &&
        !/[\w-]$/.test(before) &&
        !/^\d/.test(parts[i + 1] ?? ""),
    );
