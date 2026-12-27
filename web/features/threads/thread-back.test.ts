import { expect, it } from "vitest";
import { threadBack } from "./thread-back";

it("goes back to the page that opened the thread, with its search", () => {
  const search = { source: "github", hideComplete: true };
  expect(threadBack({ from: "activity", search })).toEqual({
    to: "/f/$slug/activity",
    label: "Back to Activity",
    search,
  });
  expect(threadBack({ from: "automations" })).toEqual({
    to: "/f/$slug/automations",
    label: "Back to Automations",
    search: {},
  });
});

it("goes back to Threads from anywhere else", () => {
  const threads = {
    to: "/f/$slug/threads",
    label: "Back to Threads",
    search: {},
  };
  expect(threadBack({})).toEqual(threads);
  // An entry of an older or newer version.
  const other = { from: "constructor", search: "x" } as never;
  expect(threadBack(other)).toEqual(threads);
  expect(threadBack({ from: "activity", search: "x" as never }).search).toEqual(
    {},
  );
});
