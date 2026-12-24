import { expect, test } from "vitest";
import {
  actionConfirm,
  actionLabel,
  actionsOf,
  doneActions,
} from "./action-text";

const c = { id: 1, title: "Hi", lastMessageId: 1, archivedAt: null };

test("a button names what it touches, and only a permanent action asks first", () => {
  const archive = {
    kind: "archive_conversations",
    conversations: [c],
    reason: "r",
  } as const;
  expect(actionLabel({ ...archive, conversations: [c] })).toBe(
    "Archive 1 Conversation",
  );
  expect(actionConfirm({ ...archive, conversations: [c] })).toBeNull();
  const remove = {
    kind: "delete_conversations" as const,
    conversations: [c, { ...c, id: 2 }],
    reason: "r",
  };
  expect(actionLabel(remove)).toBe("Delete 2 Conversations");
  expect(actionConfirm(remove)).toMatch(/for good/);
});

test("the done ones are read from Nakara's lines only", () => {
  const meta = { action: { message: 5, index: 1 } };
  expect([
    ...doneActions([
      { author: "nakara", meta },
      { author: "operator", meta: { action: { message: 5, index: 0 } } },
      { author: "nakara", meta: null },
    ]),
  ]).toEqual(["5:1"]);
  expect(actionsOf(null)).toEqual([]);
});
