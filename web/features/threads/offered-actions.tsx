import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { StoredAction } from "../../../src/web/api.ts";
import { doAction } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { actionConfirm, actionLabel } from "./action-text";

/** The actions a Foreman's answer offers, each done by its own button. */
export function OfferedActions({
  conversation,
  message,
  actions,
  done,
}: {
  conversation: number;
  message: number;
  actions: readonly StoredAction[];
  /** `<message>:<index>` of the ones already done. */
  done: ReadonlySet<string>;
}) {
  return (
    <ul className="offered-actions" aria-label="Offered actions">
      {actions.map((action, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: The list never changes; the index is the action's name.
        <li key={index} className="offered-action">
          <OfferedAction
            conversation={conversation}
            message={message}
            index={index}
            action={action}
            done={done.has(`${message}:${index}`)}
          />
        </li>
      ))}
    </ul>
  );
}

function OfferedAction({
  conversation,
  message,
  index,
  action,
  done,
}: {
  conversation: number;
  message: number;
  index: number;
  action: StoredAction;
  done: boolean;
}) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const act = useMutation({
    mutationFn: () => doAction(conversation, message, index),
    onSettled: () => {
      setAsking(false);
      for (const key of ["conversation", "conversations", "items", "item"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const label = actionLabel(action);
  const confirm = actionConfirm(action);
  const finished = done || act.isSuccess;
  return (
    <>
      <p className="offered-action-reason">{action.reason}</p>
      {"conversations" in action ? (
        <details className="offered-action-details">
          <summary>What it touches</summary>
          <ul>
            {action.conversations.map((c) => (
              <li key={c.id}>
                <span className="tabular-nums">c#{c.id}</span> {c.title}
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p className="offered-action-details">
          #{action.item.id} {action.item.title}
        </p>
      )}
      {action.kind === "message_work_item" && (
        <blockquote className="offered-action-message">
          {action.message}
        </blockquote>
      )}
      {finished ? (
        <p className="offered-action-done" role="status">
          <Icon name="check" className="size-icon-sm" />
          Done
        </p>
      ) : asking && confirm ? (
        <fieldset className="offered-action-confirm">
          <legend className="sr-only">{label}?</legend>
          <p>{confirm}</p>
          <div className="offered-action-buttons">
            <button
              type="button"
              className="danger-solid"
              disabled={act.isPending}
              onClick={() => act.mutate()}
            >
              {action.kind === "cancel" ? label : `${label} permanently`}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={act.isPending}
              onClick={() => setAsking(false)}
            >
              Keep
            </button>
          </div>
        </fieldset>
      ) : (
        <button
          type="button"
          className={confirm ? "danger" : "ghost"}
          disabled={act.isPending}
          onClick={() => (confirm ? setAsking(true) : act.mutate())}
        >
          {label}
        </button>
      )}
      {act.error && (
        <p className="form-error" role="alert">
          {act.error.message}
        </p>
      )}
    </>
  );
}
