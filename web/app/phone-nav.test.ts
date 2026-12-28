import { describe, expect, it } from "vitest";
import {
  backTarget,
  factoryState,
  phoneFrame,
  showBottomNav,
  slide,
} from "./phone-nav";

const at = (pathname: string, search = {}, index = 0) => ({
  pathname,
  search,
  index,
});

describe("phoneFrame", () => {
  it.each([
    ["/home", {}, "home"],
    ["/inbox", {}, "tab"],
    ["/home/activity", {}, "tab"],
    ["/catch-up", {}, "cards"],
    ["/inbox", { item: 3 }, "thread"],
    ["/all", {}, "feed"],
    ["/all", { conversation: 3 }, "thread"],
    ["/f/harbor/threads", {}, "feed"],
    ["/f/harbor/threads/", {}, "feed"],
    ["/f/harbor/threads", { item: 3 }, "thread"],
    ["/f/harbor/activity", {}, "page"],
    ["/items/3", {}, "thread"],
    ["/home/connectors", {}, "page"],
  ])("%s %o is %s", (pathname, search, frame) => {
    expect(phoneFrame({ pathname, search })).toBe(frame);
  });
});

it("shows the bar on its three pages, and not over the keyboard", () => {
  const shown = (
    ["home", "tab", "feed", "thread", "cards", "page"] as const
  ).filter((frame) => showBottomNav({ frame, keyboardOpen: false }));
  expect(shown).toEqual(["home", "tab"]);
  expect(showBottomNav({ frame: "tab", keyboardOpen: true })).toBe(false);
});

it("goes back from a direct link to the channel, the list or Home", () => {
  expect(backTarget(at("/f/harbor/threads", { item: 3 }))).toBe(
    "/f/harbor/threads",
  );
  expect(backTarget(at("/all", { conversation: 3 }))).toBe("/all");
  expect(backTarget(at("/inbox", { item: 3 }))).toBe("/inbox");
  for (const path of ["/f/harbor/threads", "/f/harbor/agents", "/runs/4"])
    expect(backTarget(at(path))).toBe("/home");
});

describe("slide", () => {
  const channel = at("/f/harbor/threads", {}, 1);
  it("follows the history", () => {
    expect(slide({ from: at("/home"), to: channel })).toBe("forward");
    expect(slide({ from: channel, to: at("/home") })).toBe("back");
    const thread = at("/f/harbor/threads", { item: 3 }, 2);
    expect(slide({ from: channel, to: thread })).toBe("forward");
  });
  it("keeps the bar's pages, filters, dialogs and redirects in place", () => {
    expect(slide({ from: at("/home"), to: at("/inbox", {}, 1) })).toBe(false);
    expect(
      slide({ from: channel, to: at("/f/harbor/threads", { new: 1 }, 2) }),
    ).toBe(false);
    expect(slide({ from: at("/home"), to: at("/all") })).toBe(false);
    expect(slide({ from: undefined, to: channel })).toBe(false);
  });
});

it("says the most pressing thing about a factory", () => {
  const paused = { paused: true };
  const running = { paused: false };
  const say = (
    factory: { paused: boolean },
    errors: number | null,
    working: number,
  ) => factoryState({ factory, errors, working }).text;
  expect(say(paused, 1, 2)).toBe("Definition has 1 error, not running");
  expect(say(paused, null, 2)).toBe("Paused");
  expect(say(running, null, 2)).toBe("2 agents working");
  expect(say(running, null, 1)).toBe("1 agent working");
  expect(say(running, null, 0)).toBe("Nothing running");
});
