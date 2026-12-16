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
  if (edit === null)
    return (
      <div className="conversation-title-row">
        <h1 className="conversation-title">{title}</h1>
        <button
          type="button"
          className="channel-icon"
          aria-label="Rename"
          title="Rename"
          onClick={() => {
            rename.reset();
            setEdit(openRename(title));
          }}
        >
          <Icon name="pencil" className="size-icon-sm" />
        </button>
      </div>
    );
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const key = renameKey(event.key, edit);
    if (key.action === "type") return;
    event.preventDefault();
    // Escape cancels the rename; the panel stays open.
    event.stopPropagation();
    if (key.action === "cancel") setEdit(null);
    else if (!rename.isPending) rename.mutate(key.title);
  };
  return (
    <div className="conversation-rename">
      <input
        // biome-ignore lint/a11y/noAutofocus: The Operator just asked to rename it.
        autoFocus
        className="input conversation-rename-input"
        aria-label="Conversation title"
        value={edit.draft}
        maxLength={RENAME_LENGTH}
        disabled={rename.isPending}
        onChange={(event) => setEdit({ ...edit, draft: event.target.value })}
        onKeyDown={onKeyDown}
        onFocus={(event) => event.currentTarget.select()}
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
