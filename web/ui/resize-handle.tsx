import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

// Panels the Operator can resize, as in Slack (#170): a handle on a panel's
// edge sets a CSS variable the layout reads; the width is kept per browser.
// Double-click resets it; arrow keys move a focused handle.

export interface PanelSize {
  /** The CSS variable the layout reads, e.g. `--sidebar-width`. */
  variable: string;
  /** localStorage key. */
  key: string;
  min: number;
  max: number;
  /** The width when unset, which the token gives. */
  fallback: number;
}

export const SIDEBAR: PanelSize = {
  variable: "--sidebar-width",
  key: "nakara.sidebar-width",
  min: 200,
  max: 420,
  fallback: 256,
};

export const THREAD_PANEL: PanelSize = {
  variable: "--thread-panel-width",
  key: "nakara.thread-panel-width",
  min: 360,
  max: 900,
  fallback: 460,
};

const STEP = 16;

function stored(size: PanelSize): number | null {
  try {
    const value = Number(localStorage.getItem(size.key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function apply(size: PanelSize, width: number | null) {
  const root = document.documentElement.style;
  if (width === null) root.removeProperty(size.variable);
  else root.setProperty(size.variable, `${width}px`);
}

/** Put the saved widths in place before the first paint of the shell. */
export function restorePanelSizes() {
  for (const size of [SIDEBAR, THREAD_PANEL]) {
    const width = stored(size);
    if (width !== null)
      apply(size, Math.min(size.max, Math.max(size.min, width)));
  }
}

export function ResizeHandle({
  size,
  edge,
  label,
}: {
  size: PanelSize;
  /** The panel's edge the handle sits on: dragging away from the panel grows it. */
  edge: "left" | "right";
  label: string;
}) {
  const [width, setWidth] = useState(() => stored(size) ?? size.fallback);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  // The width as the panel shows it now (a token, until the Operator sets one).
  // The handle sits in a rail on the panel's edge.
  const measure = (handle: HTMLElement) =>
    handle.parentElement?.parentElement?.getBoundingClientRect().width ?? width;

  const set = (next: number, save = true) => {
    const clamped = Math.round(Math.min(size.max, Math.max(size.min, next)));
    setWidth(clamped);
    apply(size, clamped);
    if (save)
      try {
        localStorage.setItem(size.key, String(clamped));
      } catch {
        // Private mode: the width lasts this visit.
      }
  };

  const reset = () => {
    setWidth(size.fallback);
    apply(size, null);
    try {
      localStorage.removeItem(size.key);
    } catch {
      // Nothing was saved.
    }
  };

  // Keep the resize cursor everywhere while dragging, and no text selection.
  useEffect(() => {
    if (!dragging) return;
    document.body.classList.add("resizing");
    return () => document.body.classList.remove("resizing");
  }, [dragging]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width: measure(event.currentTarget) };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const moved = event.clientX - start.x;
    set(start.width + (edge === "right" ? moved : -moved), false);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture(event.pointerId);
    set(measure(event.currentTarget));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? STEP * 4 : STEP;
    const grow = edge === "right" ? "ArrowRight" : "ArrowLeft";
    const shrink = edge === "right" ? "ArrowLeft" : "ArrowRight";
    const current = measure(event.currentTarget);
    if (event.key === grow) set(current + step);
    else if (event.key === shrink) set(current - step);
    else if (event.key === "Home") set(size.min);
    else if (event.key === "End") set(size.max);
    else if (event.key === "Enter") reset();
    else return;
    event.preventDefault();
  };

  return (
    // A rail the panel's height; the handle in it stays in view as the page
    // scrolls, so it is always under the pointer and focus never jumps.
    <div className="resize-rail" data-edge={edge}>
      {/* biome-ignore lint/a11y/useSemanticElements: A focusable splitter is a separator with a value; <hr> cannot take focus or keys. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuemin={size.min}
        aria-valuemax={size.max}
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        className="resize-handle"
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={reset}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
