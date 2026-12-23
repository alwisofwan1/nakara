import type { LessonDto } from "../../../src/web/api.ts";

/** How many lessons Activity shows before "Show all". */
export const LESSONS_SHOWN = 5;

/** The most repeated mistake first; ties keep their order. */
export const sortLessons = (lessons: readonly LessonDto[]) =>
  [...lessons].sort((a, b) => b.recurrences - a.recurrences);

/** Where the first sentence ends: a stop, then a space and a capital, never inside "e.g." or "i.e.". */
const FIRST_SENTENCE = /^(.+?(?<!\be\.g|\bi\.e)[.!?])\s+(?=[A-Z`(])/s;

/**
 * A lesson as Activity shows it: its first sentence is the rule, in bold; the
 * rest says how to follow it; the mistake behind it opens on request.
 */
export function lessonView(lesson: Pick<LessonDto, "lines" | "mistake">) {
  const text = lesson.lines.join(" ").trim();
  const match = FIRST_SENTENCE.exec(text);
  const rule = match?.[1] ?? text;
  const how = match ? text.slice(match[0].length).trim() : "";
  return { rule, how, why: lesson.mistake };
}
