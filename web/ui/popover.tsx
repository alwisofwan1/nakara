import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

/**
 * A button that opens a small panel under it: a non-modal dialog. A click
 * outside or Escape closes it, and Escape gives focus back to the button.
 * Escape on the button or in the panel is handled here, so a thread panel
 * around it does not close too.
 */
export function Popover({
  label,
  title,
  button,
  className = "",
  children,
}: {
  /** The button's and the panel's accessible name. */
  label: string;
  title?: string;
  button: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from the button or the panel, which hold focus.
    <div className="popover" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className="channel-icon"
        aria-label={label}
        title={title ?? label}
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        {button}
      </button>
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        className={`popover-panel ${className}`}
        hidden={!open}
      >
        {open && children}
      </div>
    </div>
  );
}
