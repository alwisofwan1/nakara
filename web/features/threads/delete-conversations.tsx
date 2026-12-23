import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { refreshSearch } from "../../app/events";
import { useToast } from "../../app/toast";
import {
  deleteArchivedConversations,
  deleteConversation,
  deletePreviewQuery,
} from "../../lib/api";
import { Icon } from "../../ui/icons";
import {
  type DeleteScope,
  deleteLines,
  deleteResult,
  scopeName,
} from "./delete-text";

/** Opens the confirmation for every archived Conversation of the feed (#237). */
export function DeleteArchivedButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="danger" onClick={onClick}>
      <Icon name="trash" className="size-icon-sm" />
      Delete all archived
    </button>
  );
}

interface Props {
  scope: DeleteScope;
  onOpenChange: (open: boolean) => void;
  /** The Conversations that are gone, once their queries are. */
  onDeleted?: (ids: readonly number[]) => void;
}

/**
 * The confirmation of a permanent delete (#237), of one archived Conversation
 * or of a feed's whole archive. Keep it mounted beside what the delete
 * removes, not inside: the list changes before the answer comes.
 */
export function DeleteConversationsDialog({
  open,
  ...props
}: Props & { open: boolean }) {
  // Not closed while a delete is under way: its answer comes here.
  const pending = useRef(false);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next || !pending.current) props.onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Confirmation {...props} pending={pending} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Confirmation({
  scope,
  onOpenChange,
  onDeleted,
  pending,
}: Props & { pending: { current: boolean } }) {
  const client = useQueryClient();
  const toast = useToast();
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  // Read once: what is confirmed is what was shown.
  const { data: preview, error } = useQuery(deletePreviewQuery(scope));
  const free = preview?.conversations.filter((c) => !c.busy) ?? [];
  const all = "slug" in scope;
  const remove = useMutation({
    mutationFn: async () => {
      pending.current = true;
      const [one] = free;
      if (!all && one) {
        await deleteConversation(one);
        return { deleted: [one.id], skipped: [], unknown: [], untried: [] };
      }
      // The dialog said that the busy ones are skipped: they are not sent.
      const done = await deleteArchivedConversations(
        "slug" in scope ? scope.slug : null,
        free,
      );
      const busy = (preview?.conversations ?? [])
        .filter((c) => c.busy)
        .map(({ id }) => ({ id, reason: "busy" as const }));
      return { ...done, skipped: [...done.skipped, ...busy] };
    },
    onSettled: () => {
      pending.current = false;
      for (const key of ["conversations", "timeline", "runs", "status"])
        void client.invalidateQueries({ queryKey: [key] });
      refreshSearch(client);
    },
    onSuccess: (result) => {
      onOpenChange(false);
      onDeleted?.(result.deleted);
      for (const id of result.deleted)
        client.removeQueries({ queryKey: ["conversation", id] });
      // Gone or not: an open panel asks, and says so itself when it is.
      for (const id of result.unknown)
        void client.invalidateQueries({ queryKey: ["conversation", id] });
      const failed = result.unknown.length + result.untried.length > 0;
      toast({
        ...(all ? deleteResult(result) : { title: "Conversation deleted" }),
        tone: result.deleted.length && !failed ? "ok" : "bad",
      });
    },
  });
  const refusal = all ? null : preview?.conversations[0]?.refusal;
  const problem = remove.error?.message ?? error?.message ?? refusal;
  return (
    <Dialog.Content
      className="modal"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        opener.current = document.activeElement;
        cancel.current?.focus();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (opener.current instanceof HTMLElement) opener.current.focus();
      }}
    >
      <div className="modal-head">
        <Dialog.Title className="text-heading font-bold">
          {all
            ? `Delete all archived Conversations of ${scopeName(scope.slug)}?`
            : "Delete this Conversation permanently?"}
        </Dialog.Title>
      </div>
      <div className="modal-body">
        <Dialog.Description asChild>
          <div className="grid gap-3 text-meta">
            {!preview ? (
              !error && <p role="status">Reading what would be deleted…</p>
            ) : preview.conversations.length === 0 ? (
              <p>Nothing is archived here any more.</p>
            ) : (
              deleteLines(scope, preview).map((line) => (
                <p key={line} className="wrap-anywhere">
                  {line}
                </p>
              ))
            )}
          </div>
        </Dialog.Description>
        {problem && (
          <p className="form-error" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="modal-foot justify-end">
        <button
          ref={cancel}
          type="button"
          className="ghost"
          disabled={remove.isPending}
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className="danger-solid"
          disabled={free.length === 0 || remove.isPending}
          onClick={() => remove.mutate()}
        >
          {remove.isPending ? "Deleting…" : "Delete permanently"}
        </button>
      </div>
    </Dialog.Content>
  );
}
