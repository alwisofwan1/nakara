// The longest values the phone pages must hold (#44), as API responses: the
// store cannot hold most of them. Live values fill in the rest.
import type { Page } from "@playwright/test";

const WORD = "Unbroken".repeat(15);
export const LONG_TITLE = `${WORD} ${"a title that goes on ".repeat(4)}`.slice(
  0,
  200,
);
export const LONG_NAME = "a-name-of-sixty-three-characters-"
  .repeat(2)
  .slice(0, 63);
const LONG_TEXT =
  `${WORD} ${"Says a lot about what it does. ".repeat(70)}`.slice(0, 2000);
/** 255 characters; the last digit is the weekday. */
const LONG_CRON = `${"0,".repeat(123)}0 9 * * 1`;

export interface Item {
  id: number;
  title: string;
  group: string;
  source: string;
  [key: string]: unknown;
}
export interface Activity {
  items: Item[];
  [key: string]: unknown;
}

export const live = async (page: Page, path: string) =>
  (await page.request.get(`./api/f/default/${path}`)).json();

/** Everything Activity can say below its list. */
export const FIGURES = {
  outcomes: {
    prs: 9999,
    merged: 9998,
    closedUnmerged: 1,
    revisionsPerItem: 1.03,
    costPerMergedPrUsd: 12345.67,
    medianCycleHours: 9999,
    split: {
      single: {
        items: 9999,
        prs: 9999,
        merged: 9998,
        revisionsPerItem: 9999.9,
        costPerMergedPrUsd: 12345.67,
        medianCycleHours: 9999,
      },
      bestOfN: {
        items: 2,
        prs: 2,
        merged: 1,
        revisionsPerItem: 9999.9,
        costPerMergedPrUsd: 12345.67,
        medianCycleHours: 9999,
      },
    },
  },
  scores: [
    {
      scorer: LONG_NAME,
      sampled: 9999,
      scored: 9998,
      failed: 1,
      passed: 9997,
      passRate: 0.999,
      meanScore: 0.785,
      split: {
        single: { scored: 9998, passed: 9997, passRate: 0.999 },
        bestOfN: { scored: 9998, passed: 9997, passRate: 0.999 },
      },
    },
  ],
  lessons: Array.from({ length: 9 }, (_, index) => ({
    id: index + 1,
    lines: index
      ? [`Lesson number ${index + 1}.`, "Do it like this."]
      : [LONG_TITLE, LONG_TEXT.slice(0, 400)],
    mistake: `The mistake behind lesson ${index + 1}. ${WORD}`,
    recurrences: index % 3,
    approvedAt: "2026-12-09T07:14:23.086Z",
    itemId: 1,
    suggestCheck: index === 0,
  })),
  uncheckedCorrections: 9999,
};

/** Activity with its longest rows first. */
export async function longActivity(page: Page): Promise<Activity> {
  const activity = await live(page, "items");
  const [item] = activity.items;
  const long = {
    ...item,
    id: 99_999,
    title: LONG_TITLE,
    group: "triage",
    agent: { ...item.agent, name: LONG_NAME, running: true, queued: false },
    needsYou: { kind: "question", label: "Answer the question" },
    budget: { ...item.budget, usedUsd: 12_345.67 },
    chips: ["source", "issue", "spec", "pr", "ci", "review"].map((kind) => ({
      kind,
      label: `${kind} acme/a-repository-with-a-long-name#9999`,
      icon: "git-pull-request",
      url: "https://github.com/acme/widgets/pull/9999",
    })),
  };
  return {
    ...activity,
    summary: { open: 9999, needsYou: 9999, costUsd: 12_345.67 },
    items: [long, { ...long, id: 99_998, title: WORD }, ...activity.items],
    ...FIGURES,
  };
}

export async function longAgents(page: Page) {
  const agents = await live(page, "agents");
  return agents.map((agent: object, index: number) => ({
    ...agent,
    name: `${index}${LONG_NAME}`.slice(0, 63),
    description: LONG_TEXT,
    model: "m".repeat(100),
  }));
}

export async function longAgent(page: Page) {
  const agent = await live(page, "agents/implement");
  return {
    ...agent,
    name: LONG_NAME,
    description: LONG_TEXT,
    gitTracked: true,
    form: { ...agent.form, description: LONG_TEXT, model: "m".repeat(100) },
    settings: agent.settings.map((setting: object) => ({
      ...setting,
      value: `${LONG_NAME}, ${LONG_NAME}`,
    })),
    automations: [{ name: LONG_NAME, enabled: true, triggers: [LONG_CRON] }],
    runs: [
      {
        id: 99_999,
        status: "succeeded",
        startedAt: "2026-12-27T03:44:10.000Z",
      },
    ],
  };
}

export async function longAutomations(page: Page) {
  const automations = await live(page, "automations");
  const [first] = automations;
  const cron = {
    provider: "schedule",
    event: "cron_fired",
    filter: { labels: [WORD] },
    cron: LONG_CRON,
    nextFire: "2026-12-28T06:00:00.000Z",
  };
  return [
    {
      ...first,
      name: LONG_NAME,
      displayName: LONG_TITLE,
      description: LONG_TEXT,
      instructions: LONG_TEXT,
      model: "m".repeat(100),
      enabled: true,
      itemCount: 9999,
      triggers: [1, 2, 3, 4, 5].map((hour) => ({
        ...cron,
        cron: `${LONG_CRON.slice(0, 254)}${hour}`,
      })),
      recentItems: [
        {
          id: 99_999,
          title: LONG_TITLE,
          stage: "building",
          createdAt: "2026-12-27T03:44:10.000Z",
        },
      ],
    },
    ...automations,
  ];
}
