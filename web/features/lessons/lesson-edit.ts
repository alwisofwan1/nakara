/** What the server takes for one lesson (src/definition/write.ts). */
export const MAX_LINES = 3;
export const MAX_CHARS = 200;

/** A lesson's lines as typed: trimmed, without the empty ones. */
export const linesOf = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** Why the text cannot be saved as one lesson yet, or null when it can. */
export function lessonProblem(text: string): string | null {
  const lines = linesOf(text);
  if (lines.length === 0) return "Write at least one line.";
  if (lines.length > MAX_LINES)
    return `A lesson is at most ${MAX_LINES} lines; this has ${lines.length}.`;
  const long = lines.findIndex((line) => line.length > MAX_CHARS);
  return long < 0
    ? null
    : `Line ${long + 1} has ${lines[long]?.length} characters; at most ${MAX_CHARS}.`;
}
