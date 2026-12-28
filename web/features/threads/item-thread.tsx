import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useState } from "react";
import { useBack } from "../../app/phone-bar";
import { itemQuery } from "../../lib/api";
import { CancelDialog, type Item, money, useNow } from "../item/item-cards";
import { Properties } from "../item/item-view";
import { PhoneItemView } from "../item/phone-item-view";
import { PhoneThreadHeader } from "./phone-thread-header";
import { threadMenu } from "./thread-menu";

/**
 * A Work Item's thread on a phone, wherever it opens: in its channel, from
 * Needs you, or at `/items/:id`, where the links of Telegram and Slack land.
 */
export function ItemThread({ id }: { id: number }) {
  const { data, error } = useQuery(itemQuery(id));
  // Opened from a link, Back leads to its channel.
  const up = data?.factory ? `/f/${data.factory}/threads` : undefined;
  const { back } = useBack(up);
  const [dialog, setDialog] = useState<"details" | "cancel" | null>(null);
  const closeDialog = (open: boolean) => !open && setDialog(null);
  // Escape goes back, unless a field or an open menu wants it.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !target.closest("input, textarea, select, [role=menu], [role=dialog]")
    )
      back();
  };
  return (
    <aside
      className="thread-panel"
      aria-label={`Work item #${id}`}
      onKeyDown={onKeyDown}
    >
      <PhoneThreadHeader
        title={data?.title ?? `Work Item #${id}`}
        up={up}
        facts={
          data &&
          `#${data.factory} · ${money(data.budget.usedUsd)} of ${money(data.budget.limitUsd)}`
        }
        entries={
          data
            ? threadMenu({ kind: "item", archived: false, closed: data.closed })
            : []
        }
        onSelect={(entry) => {
          if (entry === "details" || entry === "cancel") setDialog(entry);
        }}
      />
      {data && (
        <>
          <DetailsDialog
            item={data}
            open={dialog === "details"}
            onOpenChange={closeDialog}
          />
          <CancelDialog
            item={data}
            open={dialog === "cancel"}
            onOpenChange={closeDialog}
          />
        </>
      )}
      <div className="thread-panel-body thread-panel-body-item">
        {data ? (
          <PhoneItemView key={data.id} item={data} />
        ) : (
          <p className="text-meta text-muted" role="status">
            {error ? error.message : "Loading…"}
          </p>
        )}
      </div>
    </aside>
  );
}

/** The thread's Details, from its menu, as a dialog. */
function DetailsDialog({
  item,
  open,
  onOpenChange,
}: {
  item: Item;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="modal phone-details"
          aria-describedby={undefined}
        >
          <div className="modal-head">
            <Dialog.Title className="font-semibold">Details</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              ×
            </Dialog.Close>
          </div>
          <div className="modal-body">
            <PanelDetails item={item} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The panel's Details: the item page's Properties. */
export function PanelDetails({ item }: { item: Item }) {
  const now = useNow(30_000);
  return <Properties item={item} now={now} />;
}
