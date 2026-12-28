import { describe, expect, it } from "vitest";
import type { ItemViewDto, RunRowDto } from "../../../src/web/api.ts";
import { mayMissRuns, recentDays } from "./recent";

// Local times: a day is the browser's.
const at = (day: number, hour: number) =>
  new Date(2026, 11, day, hour).toISOString();
const now = new Date(2026, 11, 28, 9).getTime();

const run = (
  id: number,
  startedAt: string,
  endedAt: string | null,
  status: RunRowDto["status"] = "succeeded",
) => ({ id, startedAt, endedAt, status }) as RunRowDto;
const item = (id: number, closedAt: string | null) =>
  ({ id, closedAt }) as ItemViewDto;

describe("what ended", () => {
  it("joins runs and closed Work Items by day, the newest first", () => {
    const days = recentDays(
      [
        run(1, at(28, 7), null, "running"),
        run(2, at(28, 6), null, "queued"),
        // Counted on the day it ended.
        run(3, at(27, 23), at(28, 1)),
        run(4, at(27, 8), at(27, 9), "failed"),
        run(5, at(26, 8), at(26, 9)),
      ],
      [
        { factory: "harbor", items: [item(1, at(28, 5)), item(2, null)] },
        { factory: "default", items: [item(3, at(27, 20))] },
      ],
      now,
    );
    expect(days.map((d) => [d.label, d.ended.map((e) => e.key)])).toEqual([
      ["Today", ["item:1", "run:3"]],
      ["Yesterday", ["item:3", "run:4"]],
    ]);
  });

  it("leaves out a day without any", () => {
    expect(recentDays([run(1, at(25, 1), at(25, 2))], [], now)).toEqual([]);
  });

  it("says when the latest runs do not reach back far enough", () => {
    const runs = [run(2, at(28, 7), null), run(1, at(27, 7), null)];
    expect(mayMissRuns({ runs, truncated: true }, now)).toBe(true);
    expect(mayMissRuns({ runs, truncated: false }, now)).toBe(false);
    const older = [...runs, run(0, at(26, 7), null)];
    expect(mayMissRuns({ runs: older, truncated: true }, now)).toBe(false);
  });
});
