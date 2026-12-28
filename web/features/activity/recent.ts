// What ended today and yesterday, on a phone's Activity
// (docs/specs/phone-redesign-3.md, 33).
import type { ItemViewDto, RunRowDto } from "../../../src/web/api.ts";
import { dayLabel } from "../../lib/format";

export type Ended = { key: string; at: string } & (
  | { kind: "run"; run: RunRowDto }
  | { kind: "item"; item: ItemViewDto; factory: string }
);

export interface Day {
  label: "Today" | "Yesterday";
  ended: Ended[];
}

/** Runs that hold an agent now, or wait for a free slot. */
export const isWorking = (run: Pick<RunRowDto, "status">): boolean =>
  run.status === "running" || run.status === "queued";

/**
 * The runs that ended and the Work Items that closed today and yesterday, by
 * the browser's own days, the newest first. A day without any is left out.
 */
export function recentDays(
  runs: readonly RunRowDto[],
  items: readonly { factory: string; items: readonly ItemViewDto[] }[],
  now: number,
): Day[] {
  const ended: Ended[] = [
    ...runs
      .filter((run) => !isWorking(run))
      .map((run) => ({
        kind: "run" as const,
        key: `run:${run.id}`,
        at: run.endedAt ?? run.startedAt,
        run,
      })),
    ...items.flatMap(({ factory, items }) =>
      items.flatMap((item) =>
        item.closedAt === null
          ? []
          : {
              kind: "item" as const,
              key: `item:${item.id}`,
              at: item.closedAt,
              item,
              factory,
            },
      ),
    ),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (["Today", "Yesterday"] as const)
    .map((label) => ({
      label,
      ended: ended.filter(({ at }) => dayLabel(at, now) === label),
    }))
    .filter((day) => day.ended.length > 0);
}

/** Whether `runs`, cut to the latest, may leave some of the two days out. */
export const mayMissRuns = (
  data: { runs: readonly RunRowDto[]; truncated: boolean },
  now: number,
): boolean => {
  const oldest = data.runs.at(-1);
  return (
    data.truncated &&
    oldest !== undefined &&
    ["Today", "Yesterday"].includes(dayLabel(oldest.startedAt, now))
  );
};
