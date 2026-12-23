import { describe, expect, it } from "vitest";
import type { LessonDto } from "../../../src/web/api.ts";
import { lessonView, sortLessons } from "./lessons";

const lesson = (id: number, recurrences: number): LessonDto => ({
  id,
  lines: [`rule ${id}`],
  mistake: "",
  recurrences,
  approvedAt: null,
});

describe("lessonView", () => {
  it("makes the first sentence the rule", () => {
    expect(
      lessonView({
        lines: [
          "Never derive a path from a slug. Store the path on the record, e.g. Harness or Runner, and read it there.",
        ],
        mistake: "Resolved by slug.",
      }),
    ).toEqual({
      rule: "Never derive a path from a slug.",
      how: "Store the path on the record, e.g. Harness or Runner, and read it there.",
      why: "Resolved by slug.",
    });
  });
  it("does not split inside e.g. or a path", () => {
    expect(
      lessonView({ lines: ["Test it, e.g. With a spy in web/."], mistake: "" })
        .how,
    ).toBe("");
  });
  it("joins lines, then splits", () => {
    expect(
      lessonView({ lines: ["Do X.", "Test Y.", "Then Z."], mistake: "Did W." }),
    ).toEqual({ rule: "Do X.", how: "Test Y. Then Z.", why: "Did W." });
  });
  it("has no how for a one-line lesson", () => {
    expect(lessonView({ lines: ["Do X."], mistake: "" })).toEqual({
      rule: "Do X.",
      how: "",
      why: "",
    });
  });
});

describe("sortLessons", () => {
  it("puts the most repeated first and keeps ties in order", () => {
    const sorted = sortLessons([
      lesson(1, 0),
      lesson(2, 2),
      lesson(3, 0),
      lesson(4, 1),
    ]);
    expect(sorted.map((l) => l.id)).toEqual([2, 4, 1, 3]);
  });
});
