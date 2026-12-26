import { expect, test } from "vitest";
import { lessonProblem, linesOf } from "./lesson-edit";

test("lines are trimmed and empty ones dropped", () => {
  expect(linesOf(" One. \n\n Two.\n")).toEqual(["One.", "Two."]);
});

test("a lesson that the server would refuse says why", () => {
  expect(lessonProblem("One.\nTwo.\nThree.")).toBeNull();
  expect(lessonProblem(" \n")).toMatch(/at least one/);
  expect(lessonProblem("1\n2\n3\n4")).toMatch(/this has 4/);
  expect(lessonProblem(`Ok.\n${"x".repeat(201)}`)).toMatch(/^Line 2 has 201/);
});
