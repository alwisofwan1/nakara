import * as Dialog from "@radix-ui/react-dialog";
import { type ReactNode, useRef } from "react";
import { Icon, type IconName } from "./icons";

/** A sheet from the foot of a phone; a tap beside it or Close ends it. */
export function Sheet({
  title,
  description,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  description?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const opener = useRef<Element | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-overlay" />
        <Dialog.Content
          className="sheet"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            opener.current = document.activeElement;
          }}
          onCloseAutoFocus={(event) => {
            // What opened it is no Dialog.Trigger: the focus goes back by hand.
            event.preventDefault();
            if (opener.current instanceof HTMLElement) opener.current.focus();
          }}
        >
          <div className="sheet-head">
            <div className="sheet-heading">
              <Dialog.Title className="sheet-title">{title}</Dialog.Title>
              {description && <p className="sheet-text">{description}</p>}
            </div>
            <Dialog.Close className="phone-button" aria-label="Close">
              <Icon name="x" className="size-avatar" />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What a row of a sheet shows: an icon, a name and a value at its end. */
export function SheetRow({
  icon,
  label,
  value,
  bad = false,
}: {
  icon: IconName;
  label: string;
  value?: ReactNode;
  bad?: boolean;
}) {
  return (
    <>
      <Icon name={icon} className="size-avatar shrink-0 text-muted" />
      <span className="min-w-0 flex-1">{label}</span>
      {value !== undefined && value !== null && (
        <span className="sheet-value" data-bad={bad || undefined}>
          {value}
        </span>
      )}
    </>
  );
}
