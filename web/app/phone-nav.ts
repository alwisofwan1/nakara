// Where a phone is in the app (docs/specs/phone-redesign-3.md), as pure
// functions: which frame a page has, where Back goes, and what slides.
import type { FactoryDto } from "../../src/web/api.ts";
import { plural } from "../lib/format";

/**
 * A page's frame. `tab` and `home` stand over the bar; `feed` (a channel or
 * # all) and `thread` bring their own header; `cards` is Catch up,
 * one screen of its own; `page` has the shell's.
 */
export type PhoneFrame = "home" | "tab" | "feed" | "thread" | "cards" | "page";

/** What of the URL decides the frame. */
export interface Place {
  pathname: string;
  search: { item?: unknown; conversation?: unknown };
}

const clean = (pathname: string) => pathname.replace(/(.)\/$/, "$1");
const isFeed = (pathname: string) =>
  pathname === "/all" || /^\/f\/[^/]+\/threads$/.test(pathname);

export function phoneFrame({ pathname, search }: Place): PhoneFrame {
  const path = clean(pathname);
  const open = search.item ?? search.conversation;
  if (isFeed(path)) return open === undefined ? "feed" : "thread";
  if (path === "/home") return "home";
  if (path === "/home/activity") return "tab";
  if (path === "/catch-up") return "cards";
  if (path === "/inbox") return open === undefined ? "tab" : "thread";
  if (/^\/items\/[^/]+$/.test(path)) return "thread";
  return "page";
}

/** The bar: on its three pages, and never over the keyboard. */
export const showBottomNav = (at: {
  frame: PhoneFrame;
  keyboardOpen: boolean;
}): boolean => (at.frame === "home" || at.frame === "tab") && !at.keyboardOpen;

/** Where Back goes on a page that was opened from a link. */
export const backTarget = ({ pathname, search }: Place): string => {
  const path = clean(pathname);
  if (isFeed(path) && phoneFrame({ pathname, search }) === "thread")
    return path;
  // An item beside the Inbox's list.
  return path === "/inbox" ? "/inbox" : "/home";
};

const place = ({ pathname, search }: Place) =>
  [clean(pathname), search.item, search.conversation].join("|");

/**
 * How the page of a navigation arrives: a new one slides in, and going back
 * reverses it. The bar's pages change in place, as do filters and dialogs.
 */
export function slide(at: {
  from: (Place & { index: number }) | undefined;
  to: Place & { index: number };
}): "forward" | "back" | false {
  const { from, to } = at;
  if (!from || from.index === to.index || place(from) === place(to))
    return false;
  const tab = (p: Place) => ["home", "tab"].includes(phoneFrame(p));
  if (tab(from) && tab(to)) return false;
  return to.index > from.index ? "forward" : "back";
}

/** A factory in one line, the most pressing first. */
export function factoryState(at: {
  factory: Pick<FactoryDto, "paused">;
  /** Errors that keep its definition from loading; null while it runs. */
  errors: number | null;
  working: number;
}): { text: string; tone?: "bad" | "live" } {
  if (at.errors !== null)
    return {
      text: `Definition has ${plural(at.errors, "error")}, not running`,
      tone: "bad",
    };
  if (at.factory.paused) return { text: "Paused" };
  if (at.working > 0)
    return { text: `${plural(at.working, "agent")} working`, tone: "live" };
  return { text: "Nothing running" };
}
