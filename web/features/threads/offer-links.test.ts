import { expect, test } from "vitest";
import { draftNote, waitsOf, waitsText } from "./offer-links";

test("an entry waits for what it names; in an old offer, for the one just above it", () => {
  expect(waitsOf(1, {})).toEqual([]);
  expect(waitsOf(2, {})).toEqual([1]);
  expect(waitsOf(4, {})).toEqual([3]);
  expect(waitsOf(4, { waitsFor: [] })).toEqual([]);
  expect(waitsOf(4, { waitsFor: [1, 3] })).toEqual([1, 3]);
});

test("the card says Starts at once, or names each entry by number and title", () => {
  const titles = ["Schema", "API", " "];
  expect(waitsText([], titles)).toBe("Starts at once");
  expect(waitsText([1], titles)).toBe("Waits for 1. Schema");
  expect(waitsText([1, 2], titles)).toBe("Waits for 1. Schema, 2. API");
  expect(waitsText([3], titles)).toBe("Waits for 3. (no title)");
});

test("the note says that parts share the slots and the Daily Budget only when several start at once", () => {
  expect(draftNote([])).toBe("The request links back to this Conversation.");
  expect(draftNote([{}, {}])).not.toMatch(/Daily Budget/);
  expect(draftNote([{}, { waitsFor: [] }, { waitsFor: [] }])).toMatch(
    /The 3 that start at once share the run slots and the Daily Budget/,
  );
});
