// What an offered action's button and card say. Every word that names what is
// touched comes from the database's titles, never from the Foreman's text.
import type { StoredAction } from "../../../src/web/api.ts";
import type { ConversationMessageDto } from "../../../src/web/api.ts";

const conversations = (n: number) => `${n} Conversation${n === 1 ? "" : "s"}`;

/** The button: the verb and exactly what it touches. */
export function actionLabel(action: StoredAction): string {
  switch (action.kind) {
    case "archive_conversations":
      return `Archive ${conversations(action.conversations.length)}`;
    case "delete_conversations":
      return `Delete ${conversations(action.conversations.length)}`;
    case "message_work_item":
      return `Send to #${action.item.id}`;
    case "retry":
      return `Retry #${action.item.id}`;
    case "raise_budget":
      return `Raise the budget of #${action.item.id}`;
    case "stop":
      return `Stop #${action.item.id}`;
    case "cancel":
      return `Cancel #${action.item.id}`;
  }
}

/** What a press that cannot be undone asks first; null when one press is enough. */
export function actionConfirm(action: StoredAction): string | null {
  if (action.kind === "delete_conversations")
    return "Their messages and files are deleted for good. Work Items made from them stay.";
  if (action.kind === "cancel")
    return "Its runs stop and it closes without merging.";
  return null;
}

/** The actions an answer offers, from its meta. */
export function actionsOf(meta: unknown): StoredAction[] {
  const actions = (meta as { actions?: unknown } | null)?.actions;
  return Array.isArray(actions) ? (actions as StoredAction[]) : [];
}

/** The offered actions Nakara says were done, as `<message>:<index>`. */
export function doneActions(
  messages: readonly Pick<ConversationMessageDto, "author" | "meta">[],
): Set<string> {
  return new Set(
    messages.flatMap((m) => {
      const done = (
        m.meta as { action?: { message: number; index: number } } | null
      )?.action;
      return m.author === "nakara" && done
        ? [`${done.message}:${done.index}`]
        : [];
    }),
  );
}
