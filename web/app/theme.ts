import { useSyncExternalStore } from "react";

/**
 * The Operator's theme choice. Without one the root's color-scheme follows the
 * OS (see style.css); a choice sets data-theme on the root and is remembered
 * in this browser, in every open tab.
 */
export type Theme = "light" | "dark";

const KEY = "nakara:theme";
const osDark = () => matchMedia("(prefers-color-scheme: dark)");
const isTheme = (value: unknown): value is Theme =>
  value === "light" || value === "dark";

function stored(): Theme | null {
  try {
    const value = localStorage.getItem(KEY);
    return isTheme(value) ? value : null;
  } catch {
    // Storage can be blocked; the OS theme still applies.
    return null;
  }
}

/** Applies the remembered choice; call before the first render. */
export function applyStoredTheme() {
  const theme = stored();
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

function current(): Theme {
  const chosen = document.documentElement.dataset.theme;
  if (isTheme(chosen)) return chosen;
  return osDark().matches ? "dark" : "light";
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  const media = osDark();
  // Another tab chose a theme.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY) return;
    applyStoredTheme();
    listener();
  };
  listeners.add(listener);
  media.addEventListener("change", listener);
  addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    media.removeEventListener("change", listener);
    removeEventListener("storage", onStorage);
  };
}

function choose(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Not remembered, but applied for this page.
  }
  for (const listener of listeners) listener();
}

/** The theme on screen, and a way to choose one. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  return [useSyncExternalStore(subscribe, current), choose];
}
