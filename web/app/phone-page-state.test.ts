import { expect, it } from "vitest";
import {
  forgetPage,
  headAction,
  headTags,
  lastFailure,
  leavePage,
  leftPage,
  showSaveBar,
} from "./phone-page-state";

it("headAction: nothing while the empty page holds the action itself", () => {
  expect(headAction({ empty: false })).toBe(true);
  expect(headAction({ empty: true })).toBe(false);
});

it("showSaveBar: on a phone, while something is unsaved", () => {
  expect(showSaveBar({ phone: true, dirty: true })).toBe(true);
  expect(showSaveBar({ phone: true, dirty: false })).toBe(false);
  expect(showSaveBar({ phone: false, dirty: true })).toBe(false);
});

it("headTags: one h1 on each page", () => {
  expect(headTags({ deeper: false })).toEqual({ top: "h1", main: "p" });
  expect(headTags({ deeper: true })).toEqual({ top: "div", main: "h1" });
});

it("a page is kept for its own factory, until it is forgotten", () => {
  const view = { scrollY: 420, folded: new Set(["triage"] as const) };
  leavePage("harbor", "activity", view);
  expect(leftPage("harbor", "activity")).toBe(view);
  expect(leftPage("default", "activity")).toBeUndefined();
  expect(leftPage("harbor", "automations")).toBeUndefined();
  forgetPage("harbor", "activity");
  expect(leftPage("harbor", "activity")).toBeUndefined();
});

it("lastFailure: kept while the page asks again, gone with the data", () => {
  const last = new Error("first");
  const error = new Error("second");
  const none = { data: undefined, error: null };
  expect(lastFailure({ ...none, last: null })).toBeNull();
  expect(lastFailure({ ...none, last })).toBe(last);
  expect(lastFailure({ ...none, error, last })).toBe(error);
  expect(lastFailure({ data: [], error: null, last })).toBeNull();
  // A refresh that fails: the list stays, and the failure is told.
  expect(lastFailure({ data: [], error, last })).toBe(error);
});
