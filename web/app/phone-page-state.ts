// What a phone's pages show and keep (#44), as pure functions beside the
// parts in phone-page.tsx, and what a page remembers while a thread is open.
import type { StageGroup } from "../../src/web/api.ts";

/** What the phone's pages keep in a history entry. */
interface PhoneEntryState {
  /** The entry that opening an automation, or New automation, pushed. */
  pane?: true;
  /** The thread opens with Request changes pressed (Catch up). */
  changes?: true;
  /** What Search hands to a channel's composer. */
  ask?: string;
}
declare module "@tanstack/react-router" {
  interface HistoryState extends PhoneEntryState {}
}

/** The head's action; nothing while an empty page holds the same one itself. */
export const headAction = (at: { empty: boolean }): boolean => !at.empty;

/** The bar with Discard and Save changes: only while something is unsaved. */
export const showSaveBar = (at: { phone: boolean; dirty: boolean }): boolean =>
  at.phone && at.dirty;

/** The page's one h1: its label, or, one tap deeper, the main line. */
export const headTags = (at: { deeper: boolean }) =>
  at.deeper
    ? ({ top: "div", main: "h1" } as const)
    : ({ top: "h1", main: "p" } as const);

/** A page as it was when one of its rows opened a thread. */
export interface PageView {
  scrollY: number;
  /** Activity's folded stages. */
  folded?: ReadonlySet<StageGroup>;
  /** The automation whose details were open; `scrollY` is then the list's. */
  open?: string;
}

const left = new Map<string, PageView>();
const key = (slug: string, page: string) => `${slug}/${page}`;

/** Keep how a page looks, for the way back to it. */
export const leavePage = (slug: string, page: string, view: PageView): void =>
  void left.set(key(slug, page), view);

/** How the page looked when it was left; reading does not clear it. */
export const leftPage = (slug: string, page: string): PageView | undefined =>
  left.get(key(slug, page));

export const forgetPage = (slug: string, page: string): void =>
  void left.delete(key(slug, page));

/** What a page that has nothing to show says: the newest failure, until its data comes. */
export const lastFailure = (query: {
  data: unknown;
  error: Error | null;
  /** The failure before this request. */
  last: Error | null;
}): Error | null =>
  query.error ?? (query.data === undefined ? query.last : null);
