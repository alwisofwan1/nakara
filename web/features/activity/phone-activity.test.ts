import { describe, expect, it } from "vitest";
import {
  activityHead,
  activitySections,
  activityState,
  age,
  itemDisc,
  itemFacts,
  itemTags,
  NOTES,
  numberNotes,
} from "./phone-activity";

describe("activityHead", () => {
  const head = (needsYou: number) =>
    activityHead({ open: 6, needsYou, costUsd: 148.256 });
  it("says how many items need the Operator", () => {
    expect(head(0).main).toBe("Nothing needs you");
    expect(head(1).main).toBe("1 needs you");
    expect(head(4).main).toBe("4 need you");
  });
  it("then what is open and spent", () => {
    expect(head(4).note).toBe("6 open, $148.26 spent");
    expect(activityHead({ open: 0, needsYou: 0, costUsd: 0 }).note).toBe(
      "0 open, $0.00 spent",
    );
  });
});

const NOW = Date.parse("2026-12-27T12:00:00Z");
const item = {
  id: 352,
  group: "building" as const,
  agent: { name: "implement", running: false, queued: false },
  budget: { usedUsd: 6.18 },
  updatedAt: "2026-12-27T11:56:00Z",
};

describe("itemFacts", () => {
  it("names the agent, the id, the cost and the age", () => {
    expect(itemFacts(item, NOW)).toEqual({
      agent: "implement",
      id: "#352",
      cost: "$6.18",
      age: "4m",
    });
  });
  it("says that the agent runs, not that it waits for a slot", () => {
    const agent = { ...item.agent, running: true };
    expect(itemFacts({ ...item, agent }, NOW).agent).toBe("implement running");
    const queued = { ...agent, queued: true };
    expect(itemFacts({ ...item, agent: queued }, NOW).agent).toBe("implement");
  });
  it("gives the age in one unit", () => {
    const at = (minutes: number) =>
      age(new Date(NOW - minutes * 60_000).toISOString(), NOW);
    expect([at(-5), at(0), at(59), at(60), at(1439), at(1440)]).toEqual([
      "now",
      "now",
      "59m",
      "1h",
      "23h",
      "1d",
    ]);
  });
});

describe("itemDisc", () => {
  const running = { ...item.agent, running: true };
  it("has the agent's letter, and a ring only while it runs", () => {
    expect(itemDisc(item)).toEqual({
      letter: "I",
      quiet: false,
      running: false,
    });
    expect(itemDisc({ ...item, agent: running }).running).toBe(true);
    expect(
      itemDisc({ ...item, agent: { ...running, queued: true } }).running,
    ).toBe(false);
  });
  it("is quiet once the item is complete", () => {
    expect(itemDisc({ group: "complete", agent: running })).toEqual({
      letter: "I",
      quiet: true,
      running: false,
    });
  });
});

it("itemTags: what it needs comes first, and only a chip with a URL is a link", () => {
  const pr = { kind: "pr", icon: "git-pull-request", label: "PR #9" };
  const chips = [
    { ...pr, url: "https://github.com/acme/widgets/pull/9" },
    { ...pr, kind: "ci", label: "CI", url: null },
  ] as never;
  const tags = (label: string) =>
    itemTags({ needsYou: { kind: "question", label } as never, chips }).map(
      ({ as, label, tone }) => [as, label, tone],
    );
  const rest = [
    ["a", "PR #9", undefined],
    ["span", "CI", undefined],
  ];
  expect(tags("")).toEqual(rest);
  expect(tags("Answer it")).toEqual([
    ["span", "Answer it", "attention"],
    ...rest,
  ]);
});

describe("numberNotes", () => {
  it("has one text for Outcomes and one for Learning", () => {
    expect(numberNotes({ section: "outcomes" })).toEqual([
      { about: "Cost per merged PR", text: NOTES.cost },
    ]);
    expect(numberNotes({ section: "learning" })).toEqual([
      { about: "Not checked", text: NOTES.notChecked },
    ]);
  });
  it("explains the split only where Quality shows one", () => {
    const texts = (split: boolean) =>
      numberNotes({ section: "quality", split }).map(({ text }) => text);
    expect(texts(false)).toEqual([NOTES.notJudged]);
    expect(texts(true)).toEqual([NOTES.notJudged, NOTES.split]);
  });
});

describe("activityState", () => {
  const at = {
    loaded: true,
    failed: false,
    items: 3,
    shown: 2,
    repositories: 1,
  };
  it("shows the list, also when a refresh failed", () => {
    expect(activityState(at)).toEqual({ view: "list", hint: false });
    expect(activityState({ ...at, failed: true }).view).toBe("list");
  });
  it("loads, or failed with nothing loaded", () => {
    const none = { ...at, loaded: false, items: 0, shown: 0 };
    expect(activityState(none)).toEqual({ view: "loading", hint: false });
    expect(activityState({ ...none, failed: true }).view).toBe("failed");
    // The hint waits for the list it stands above.
    expect(activityState({ ...none, repositories: 0 }).hint).toBe(false);
  });
  it("offers work, or first a repository", () => {
    const none = { ...at, items: 0, shown: 0 };
    expect(activityState(none)).toEqual({ view: "no-work", hint: false });
    expect(activityState({ ...none, repositories: undefined }).view).toBe(
      "no-work",
    );
    expect(activityState({ ...none, repositories: 0 })).toEqual({
      view: "no-repository",
      hint: false,
    });
  });
  it("says when the choices match nothing", () => {
    expect(activityState({ ...at, shown: 0 }).view).toBe("no-match");
  });
  it("puts the repository hint above items that are there", () => {
    expect(activityState({ ...at, repositories: 0 })).toEqual({
      view: "list",
      hint: true,
    });
    expect(activityState({ ...at, shown: 0, repositories: 0 }).hint).toBe(true);
  });
});

it("activitySections: each once it has something to say", () => {
  const none = { outcomes: { prs: 0 }, scores: [], lessons: [] };
  const hidden = { outcomes: false, quality: false, lessons: false };
  expect(activitySections(undefined)).toEqual(hidden);
  expect(activitySections(none)).toEqual(hidden);
  expect(activitySections({ ...none, outcomes: { prs: 1 } }).outcomes).toBe(
    true,
  );
  expect(activitySections({ ...none, scores: [1] }).quality).toBe(true);
  expect(activitySections({ ...none, lessons: [1] }).lessons).toBe(true);
});
