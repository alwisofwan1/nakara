import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useState } from "react";
import type { ConversationDetailDto } from "../../../src/web/api.ts";
import { renameConversation } from "../../lib/api";
import { Icon } from "../../ui/icons";
import {
  openRename,
  RENAME_LENGTH,
  type RenameEdit,
  renameKey,
} from "./conversation-title";

/** Renaming a Conversation: the field's state, and what saves or cancels it. */
export function useRename(id: number, title: string) {
  const [edit, setEdit] = useState<RenameEdit | null>(null);
  const client = useQueryClient();
  const rename = useMutation({
    mutationFn: (next: string) => renameConversation(id, next),
    onSuccess: ({ conversation }) => {
      client.setQueryData<ConversationDetailDto>(["conversation", id], (old) =>
        old
          ? { ...old, conversation: { ...old.conversation, ...conversation } }
          : old,
      );
      void client.invalidateQueries({ queryKey: ["conversations"] });
      setEdit(null);
    },
  });
  /** A key in the field; the buttons press Enter and Escape for a phone. */
  const press = (key: string) => {
    if (!edit) return false;
    const pressed = renameKey(key, edit);
    if (pressed.action === "type") return false;
    if (pressed.action === "cancel") setEdit(null);
    else if (!rename.isPending) rename.mutate(pressed.title);
    return true;
  };
  return {
    edit,
    error: rename.error,
    pending: rename.isPending,
    open: () => {
      rename.reset();
      setEdit(openRename(title));
    },
    press,
    field: edit && {
      className: "input conversation-rename-input",
      "aria-label": "Conversation title",
      value: edit.draft,
      maxLength: RENAME_LENGTH,
      disabled: rename.isPending,
      onChange: (event: { target: { value: string } }) =>
        setEdit({ ...edit, draft: event.target.value }),
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (!press(event.key)) return;
        event.preventDefault();
        // Escape cancels the rename; the panel stays open.
        event.stopPropagation();
      },
      onFocus: (event: { currentTarget: HTMLInputElement }) =>
        event.currentTarget.select(),
    },
  };
}
export type Rename = ReturnType<typeof useRename>;

/**
 * A Conversation's title in its thread header, with a Rename button that
 * turns it into a text field (#183): Enter saves, Escape cancels, and an
 * empty or unchanged value saves nothing.
 */
export function ConversationTitle({
  id,
  title,
}: {
  id: number;
  title: string;
}) {
  const rename = useRename(id, title);
  if (!rename.field)
    return (
      <div className="conversation-title-row">
        <h1 className="conversation-title">{title}</h1>
        <button
          type="button"
          className="channel-icon"
          aria-label="Rename"
          title="Rename"
          onClick={rename.open}
        >
          <Icon name="pencil" className="size-icon-sm" />
        </button>
      </div>
    );
  return (
    <div className="conversation-rename">
      <input
        // biome-ignore lint/a11y/noAutofocus: The Operator just asked to rename it.
        autoFocus
        {...rename.field}
      />
      {rename.error ? (
        <p className="form-error" role="alert">
          {rename.error.message}
        </p>
      ) : (
        <p className="text-meta text-muted">Enter saves · Escape cancels</p>
      )}
    </div>
  );
}

/**
 * The rename in a phone's thread header (#43): its own Save and Cancel, since
 * a phone's keyboard has no Escape.
 */
export function PhoneRename({ rename }: { rename: Rename }) {
  return (
    <header className="phone-header phone-rename">
      <input
        // biome-ignore lint/a11y/noAutofocus: The Operator just asked to rename it.
        autoFocus
        {...rename.field}
      />
      <button
        type="button"
        className="phone-rename-button"
        disabled={rename.pending}
        onClick={() => rename.press("Escape")}
      >
        Cancel
      </button>
      <button
        type="button"
        className="phone-rename-button phone-rename-save"
        disabled={rename.pending}
        onClick={() => rename.press("Enter")}
      >
        Save
      </button>
      {rename.error && (
        <p className="form-error" role="alert">
          {rename.error.message}
        </p>
      )}
    </header>
  );
}
