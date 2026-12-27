import { expect, it } from "vitest";
import { threadMenu } from "./thread-menu";

const at = { archived: false, closed: false };

it("offers Archive on a live Conversation, and no Delete", () => {
  expect(threadMenu({ ...at, kind: "conversation" })).toEqual([
    "rename",
    "archive",
    "search",
    "new-work",
  ]);
});

it("offers Unarchive and Delete on an archived one", () => {
  expect(threadMenu({ ...at, kind: "conversation", archived: true })).toEqual([
    "rename",
    "unarchive",
    "delete",
    "search",
    "new-work",
  ]);
});

it("offers Cancel on an open Work Item only", () => {
  expect(threadMenu({ ...at, kind: "item" })).toContain("cancel");
  expect(threadMenu({ ...at, kind: "item", closed: true })).toEqual([
    "details",
    "open-page",
    "search",
    "new-work",
  ]);
});
