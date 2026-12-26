import { expect, test } from "vitest";
import type { ConversationEntryDto } from "../../../src/web/api.ts";
import { saidAbove } from "./said-above";

const message = (author: "factory" | "human", body: string) =>
  ({ kind: "message", id: 1, author, body, at: "" }) as ConversationEntryDto;

test("an ask the Foreman just said is not said twice", () => {
  expect(saidAbove([message("factory", "Which one?\n")], "Which one?")).toBe(
    true,
  );
  expect(
    saidAbove(
      [message("factory", "Spec ready: url\n\nAdds cron.")],
      "Adds cron.",
    ),
  ).toBe(true);
});

test("an ask shows in full when it is not the newest thing said", () => {
  const asked = message("factory", "Which one?");
  expect(saidAbove([asked, message("human", "Wait")], "Which one?")).toBe(
    false,
  );
  expect(saidAbove([message("human", "Which one?")], "Which one?")).toBe(false);
  expect(saidAbove([asked], "Another?")).toBe(false);
  expect(saidAbove([asked], " ")).toBe(false);
  expect(saidAbove([], "Which one?")).toBe(false);
});
