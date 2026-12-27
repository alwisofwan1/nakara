// What Activity says and shows on a phone (#44), as pure functions; each case
// is tested beside this file.
import type {
  ActivityDto,
  ItemViewDto,
  StageGroup,
  Tone,
} from "../../../src/web/api.ts";
import { isLive } from "../item/links";

/** The colour of what an item needs from the Operator. */
export const NEEDS_YOU_TONE: Record<ItemViewDto["needsYou"]["kind"], Tone> = {
  spec: "attention",
  question: "attention",
  pr: "handoff",
  failed: "bad",
  none: "muted",
};

/** The head: how many items wait for the Operator, then what is open and spent. */
export function activityHead(summary: ActivityDto["summary"]): {
  main: string;
  note: string;
} {
  const { open, needsYou, costUsd } = summary;
  return {
    main:
      needsYou === 0
        ? "Nothing needs you"
        : needsYou === 1
          ? "1 needs you"
          : `${needsYou} need you`,
    note: `${open} open, $${costUsd.toFixed(2)} spent`,
  };
}

/** How long ago, in one unit: now, 4m, 2h, 3d. */
export function age(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, (now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${Math.floor(minutes)}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

/** An item's facts line: who has it, its id, its cost and its age. */
export const itemFacts = (
  item: {
    id: number;
    agent: { name: string; running: boolean; queued: boolean };
    budget: { usedUsd: number };
    updatedAt: string;
  },
  now = Date.now(),
) => ({
  agent: `${item.agent.name}${isLive(item.agent) ? " running" : ""}`,
  id: `#${item.id}`,
  cost: `$${item.budget.usedUsd.toFixed(2)}`,
  age: age(item.updatedAt, now),
});

/** An item's disc: quiet once it is complete, ringed while its agent runs. */
export function itemDisc(item: {
  group: StageGroup;
  agent: { name: string; running: boolean; queued: boolean };
}): { letter: string; quiet: boolean; running: boolean } {
  const quiet = item.group === "complete";
  return {
    letter: (item.agent.name[0] ?? "?").toUpperCase(),
    quiet,
    running: !quiet && isLive(item.agent),
  };
}

/** What an item needs, once it needs something, then its chips; a chip's own link opens. */
export const itemTags = ({
  needsYou,
  chips,
}: Pick<ItemViewDto, "needsYou" | "chips">) => [
  ...(needsYou.label
    ? [
        {
          key: "needs-you",
          as: "span" as const,
          href: undefined,
          icon: "circle-alert" as const,
          label: needsYou.label,
          tone: NEEDS_YOU_TONE[needsYou.kind],
        },
      ]
    : []),
  ...chips.map(({ kind, url, icon, label }) => ({
    key: kind,
    as: url ? ("a" as const) : ("span" as const),
    href: url ?? undefined,
    icon,
    label,
    tone: undefined,
  })),
];

/** What a figure counts, said in full. A desktop shows it as a tooltip. */
export const NOTES = {
  cost: "Runs on codex, qwen, or pi with openai-codex record $0, so this counts the other Claude and Pi runs only.",
  notJudged:
    "The score run failed, was stopped, or its report named no label of the scorer.",
  split:
    "Items that ran one implement, and those that ran Best-of-N attempts; only a picked attempt is judged.",
  notChecked:
    "A proposal still waited, the budget was spent, the reflect run failed, or the factory had no reflect agent. Check these corrections yourself before trusting 0 recurrences.",
} as const;

interface NumberNote {
  about: string;
  text: string;
}
/** The texts of "About these numbers", for each section that has figures. */
export function numberNotes(
  at:
    | { section: "outcomes" | "learning" }
    /** `split`: the line under the figures compares single and best of N. */
    | { section: "quality"; split: boolean },
): NumberNote[] {
  switch (at.section) {
    case "outcomes":
      return [{ about: "Cost per merged PR", text: NOTES.cost }];
    case "learning":
      return [{ about: "Not checked", text: NOTES.notChecked }];
    case "quality":
      return [
        { about: "Not judged", text: NOTES.notJudged },
        ...(at.split
          ? [{ about: "Single and best of N", text: NOTES.split }]
          : []),
      ];
  }
}

/** What stands where the list does, and whether the repository hint is above it. */
export function activityState(at: {
  loaded: boolean;
  failed: boolean;
  /** Every item, and those the choices leave. */
  items: number;
  shown: number;
  /** Undefined while not yet known. */
  repositories: number | undefined;
}): {
  view:
    | "loading"
    | "failed"
    | "no-repository"
    | "no-work"
    | "no-match"
    | "list";
  hint: boolean;
} {
  if (!at.loaded)
    return { view: at.failed ? "failed" : "loading", hint: false };
  const none = at.repositories === 0;
  if (at.items === 0)
    return { view: none ? "no-repository" : "no-work", hint: false };
  return { view: at.shown === 0 ? "no-match" : "list", hint: none };
}

/** The sections under the list: each only once it has something to say. */
export const activitySections = (
  data:
    | {
        outcomes: { prs: number };
        scores: readonly unknown[];
        lessons: readonly unknown[];
      }
    | undefined,
) => ({
  outcomes: data !== undefined && data.outcomes.prs > 0,
  quality: data !== undefined && data.scores.length > 0,
  lessons: data !== undefined && data.lessons.length > 0,
});
