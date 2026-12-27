import { type RefObject, useEffect, useSyncExternalStore } from "react";
import {
  keyboardOpen,
  type Screen,
  screenWithoutKeyboard,
} from "./phone-layout";

// The phone layout's live facts (#43): whether it applies, the on-screen
// keyboard, and the height docked at the foot of the screen.

const onResize = (changed: () => void) => {
  addEventListener("resize", changed);
  return () => removeEventListener("resize", changed);
};

/** Whether the phone layout applies. The breakpoint is the CSS's (shell.css). */
export const usePhone = (): boolean =>
  useSyncExternalStore(
    onResize,
    () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--is-phone")
        .trim() === "1",
  );

export const useViewportWidth = (): number =>
  useSyncExternalStore(onResize, () => innerWidth);

const FIELD =
  "textarea, select, [contenteditable=true], input:not([type=radio], [type=checkbox], [type=button], [type=submit], [type=file], [type=range])";

/** The keyboard: told by a field's focus and the height that is gone. */
class Keyboard {
  open = false;
  private screen: Screen = { width: 0, height: 0, guessed: false };
  private readonly watchers = new Set<() => void>();

  subscribe = (watcher: () => void): (() => void) => {
    if (!this.watchers.size) this.listen(true);
    this.watchers.add(watcher);
    this.measure();
    return () => {
      this.watchers.delete(watcher);
      if (!this.watchers.size) this.listen(false);
    };
  };

  private listen(on: boolean) {
    const change = on ? "addEventListener" : "removeEventListener";
    window[change]("resize", this.measure);
    window.visualViewport?.[change]("resize", this.measure);
    window.visualViewport?.[change]("scroll", this.measure);
    document[change]("focusin", this.measure);
    document[change]("focusout", this.settle);
  }

  // The next field has the focus only after this event.
  private settle = () => queueMicrotask(this.measure);

  private measure = () => {
    const view = window.visualViewport;
    // Zoomed in, the visual viewport is smaller without any keyboard.
    const zoomed = view ? view.scale > 1.01 : false;
    const visible = view && !zoomed ? view.height : innerHeight;
    const editing = document.activeElement?.matches(FIELD) ?? false;
    this.screen = screenWithoutKeyboard({
      was: this.screen,
      keyboardOpen: this.open,
      editing,
      width: innerWidth,
      // iOS keeps the page's own height behind its keyboard.
      height: Math.max(visible, innerHeight),
    });
    const open = keyboardOpen({
      editing,
      visibleHeight: visible,
      fullHeight: this.screen.height,
    });
    // iOS lays the keyboard over the page; other browsers resize it (the
    // viewport's interactive-widget), and nothing is left to inset.
    const inset =
      open && view
        ? Math.max(0, innerHeight - view.height - view.offsetTop)
        : 0;
    const root = document.documentElement;
    root.style.setProperty("--keyboard-inset", `${Math.round(inset)}px`);
    root.toggleAttribute("data-keyboard", open);
    if (open === this.open) return;
    this.open = open;
    for (const watcher of this.watchers) watcher();
  };
}

const keyboard = new Keyboard();

export const useKeyboardOpen = (): boolean =>
  useSyncExternalStore(keyboard.subscribe, () => keyboard.open);

/**
 * Keep an element's height in `--alerts-height` on the root: the warnings over
 * an open thread, which its foot and the toasts leave their room. It is 0
 * where the CSS lays them out as the page's own (`display: contents`).
 */
export function useAlertsHeight(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { style } = document.documentElement;
    const observer = new ResizeObserver(() =>
      style.setProperty("--alerts-height", `${element.offsetHeight}px`),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      style.removeProperty("--alerts-height");
    };
  }, [ref]);
}

/** What is docked at the foot of the screen now, and how high each part is. */
const docked = new Map<Element, number>();
const place = () => {
  const root = document.documentElement;
  let height = 0;
  for (const part of docked.values()) height += part;
  root.style.setProperty("--dock-height", `${height}px`);
};
let sizes: ResizeObserver | undefined;

/**
 * Count an element in `--dock-height` on the root while it is on screen: the
 * page's foot and the toasts keep clear of it. `active` false: not docked.
 */
export function useDocked(
  ref: RefObject<HTMLElement | null>,
  active = true,
): void {
  useEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    sizes ??= new ResizeObserver((entries) => {
      for (const { target } of entries)
        if (docked.has(target))
          docked.set(target, (target as HTMLElement).offsetHeight);
      place();
    });
    docked.set(element, element.offsetHeight);
    place();
    // With its padding: a phone's bottom inset (--safe-bottom) is only there,
    // and changes as the browser folds its bar away.
    sizes.observe(element, { box: "border-box" });
    return () => {
      sizes?.unobserve(element);
      docked.delete(element);
      place();
    };
  }, [ref, active]);
}
