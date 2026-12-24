// The actions a Foreman offers in a Conversation: checked and completed from
// the database when its turn ends, and done only when the Operator presses
// the button on the answer, each through the path the web UI takes, so
// Policy, the Budget and a delete's own checks hold.
import { readFileSync } from "node:fs";

import type { ConversationMessage, Store } from "../db.ts";
import {
  type OfferedAction,
  OfferedActions,
  type StoredAction,
} from "../mcp/offered-actions.ts";
import { deleteConversation } from "./conversation-delete.ts";
import type { FactoryRegistry } from "./registry.ts";

const closed = (stage: string) => stage === "complete" || stage === "cancelled";

/**
 * An offered action with what it names read from the database; undefined when
 * nothing it names is the factory's own, or is in a state it applies to.
 */
function resolve(
  store: Store,
  factoryId: number,
  conversationId: number,
  action: OfferedAction,
): StoredAction | undefined {
  const { reason } = action;
  if ("conversations" in action) {
    const archived = action.kind === "delete_conversations";
    const conversations = [...new Set(action.conversations)].flatMap((id) => {
      const c = store.repos.conversations.conversation(id);
      return c &&
        c.id !== conversationId &&
        c.factory_id === factoryId &&
        (c.archived_at !== null) === archived
        ? [
            {
              id: c.id,
              title: c.title,
              lastMessageId: c.last_message_id,
              archivedAt: c.archived_at,
            },
          ]
        : [];
    });
    return conversations.length
      ? { kind: action.kind, conversations, reason }
      : undefined;
  }
  const found = store.item(action.workItem);
  if (!found || found.factory_id !== factoryId || closed(found.stage))
    return undefined;
  const item = { id: found.id, title: found.title };
  return action.kind === "message_work_item"
    ? { kind: action.kind, item, message: action.message, reason }
    : { kind: action.kind, item, reason };
}

/** The actions a turn's MCP server left, completed; none when the file is missing or malformed. */
export function readActions(
  store: Store,
  path: string,
  turn: { factory_id: number; conversation_id: number },
): StoredAction[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
  const parsed = OfferedActions.safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.flatMap(
    (a) => resolve(store, turn.factory_id, turn.conversation_id, a) ?? [],
  );
}

/** The actions an answer offers, from its meta. */
export const actionsOf = (meta: string | null): StoredAction[] =>
  (JSON.parse(meta ?? "{}") as { actions?: StoredAction[] }).actions ?? [];

/** Which action of which answer a Nakara line says was done. */
export interface DoneAction {
  message: number;
  index: number;
}

const doneOf = (m: ConversationMessage): DoneAction | undefined =>
  m.author === "nakara" && m.meta
    ? (JSON.parse(m.meta) as { action?: DoneAction }).action
    : undefined;

type Registry = Pick<
  FactoryRegistry,
  "store" | "config" | "telemetry" | "conversationHolds" | "forItem" | "default"
>;

export type ActionResult =
  | { ok: true; message: ConversationMessage }
  | { ok: false; code: "not_found" | "policy"; reason: string };

/** Being done now, by store: a second press while the first runs is refused. */
const running = new WeakMap<Store, Set<string>>();

/**
 * Do action `index` of the answer `messageId`, once: the Operator pressed its
 * button. A refused one says why, leaves no line, and can be pressed again.
 */
export async function doOfferedAction(
  registry: Registry,
  conversationId: number,
  messageId: number,
  index: number,
): Promise<ActionResult> {
  const { store } = registry;
  const messages = store.repos.conversations.messages(conversationId);
  const answer = messages.find((m) => m.id === messageId);
  const action =
    answer?.author === "foreman" ? actionsOf(answer.meta)[index] : undefined;
  if (!answer || !action)
    return {
      ok: false,
      code: "not_found",
      reason: "That answer offers no such action.",
    };
  const refuse = (reason: string): ActionResult => ({
    ok: false,
    code: "policy",
    reason,
  });
  if (
    messages.some((m) => {
      const done = doneOf(m);
      return done?.message === messageId && done.index === index;
    })
  )
    return refuse("This was already done.");
  const busy = running.get(store) ?? new Set<string>();
  running.set(store, busy);
  const key = `${messageId}:${index}`;
  if (busy.has(key)) return refuse("This is being done now.");
  busy.add(key);
  // It writes to this Conversation after an await: a delete waits (#237).
  const release = registry.conversationHolds.hold(conversationId);
  try {
    const outcome = await perform(registry, answer.factory_id, action);
    if (!outcome.ok) return refuse(outcome.text);
    return {
      ok: true,
      message: store.repos.conversations.addMessage(conversationId, {
        author: "nakara",
        body: outcome.text,
        meta: { action: { message: messageId, index } satisfies DoneAction },
      }),
    };
  } finally {
    release();
    busy.delete(key);
  }
}

type Outcome = { ok: boolean; text: string };
const count = (n: number) => `${n} Conversation${n === 1 ? "" : "s"}`;

async function perform(
  registry: Registry,
  factoryId: number | null,
  action: StoredAction,
): Promise<Outcome> {
  const { store } = registry;
  const no = (text: string): Outcome => ({ ok: false, text });
  const yes = (text: string): Outcome => ({ ok: true, text });
  if ("conversations" in action) {
    if (action.kind === "archive_conversations") {
      const archived = action.conversations.filter((c) =>
        store.repos.conversations.archive(c.id),
      ).length;
      return archived
        ? yes(`Archived ${count(archived)}.`)
        : no("They are already archived or deleted.");
    }
    let deleted = 0;
    const kept: string[] = [];
    for (const c of action.conversations) {
      // Each on its own: one that changed since the offer stops no other.
      try {
        const done = await deleteConversation(registry, c.id, {
          lastMessageId: c.lastMessageId,
          archivedAt: c.archivedAt ?? "",
          ...(factoryId !== null && { factoryId }),
        });
        if (done.ok) deleted++;
        else if (done.reason !== "not_found") kept.push(`c#${c.id}`);
      } catch (error) {
        registry.telemetry.log.error("conversation.delete_failed", {
          conversation_id: c.id,
          error,
        });
        kept.push(`c#${c.id}`);
      }
    }
    if (!deleted)
      return no(
        kept.length
          ? "None was deleted: each one changed since this was offered, or is in use. Ask the Foreman to look again."
          : "They are already deleted.",
      );
    return yes(
      `Deleted ${count(deleted)} permanently.${kept.length ? ` Kept ${kept.join(", ")}: changed since the offer, or in use.` : ""}`,
    );
  }
  const { id } = action.item;
  const item = store.item(id);
  // The factory is checked again: an item never moves, but the card is old.
  if (!item || item.factory_id !== factoryId)
    return no(`Work Item #${id} not found.`);
  if (closed(item.stage)) return no(`Work Item #${id} is closed.`);
  const owner = registry.forItem(id) ?? registry.default;
  switch (action.kind) {
    case "message_work_item":
      try {
        owner.sendMessage(id, action.message);
      } catch (error) {
        return no(error instanceof Error ? error.message : String(error));
      }
      return yes(`Sent the message to #${id} ${item.title}.`);
    case "retry": {
      const result = owner.retry(id);
      return result.ok
        ? yes(`Retrying the failed run of #${id} ${item.title}.`)
        : no(result.reason);
    }
    case "raise_budget": {
      const result = owner.raiseBudget(id);
      return result.ok
        ? yes(
            `Raised the budget of #${id} to $${result.item.budget_usd.toFixed(2)}.`,
          )
        : no(result.reason);
    }
    case "stop": {
      const stopped = store
        .runs(id)
        .filter((r) => r.status === "running")
        .filter((r) => owner.stopRun(r.id).ok).length;
      return stopped
        ? yes(`Stopped ${stopped} run${stopped === 1 ? "" : "s"} of #${id}.`)
        : no(`Nothing runs in #${id}.`);
    }
    case "cancel":
      await owner.cancel(id);
      return yes(`Cancelled #${id} ${item.title}.`);
  }
}
