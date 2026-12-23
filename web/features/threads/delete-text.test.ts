import { expect, test } from "vitest";
import type { DeletePreviewDto } from "../../../src/web/api.ts";
import { deleteLines, deleteResult } from "./delete-text";

const talk = (id: number, busy = false) => ({
  id,
  title: `Talk ${id}`,
  lastMessageId: id,
  archivedAt: "2026-01-01T00:00:00.000Z",
  busy,
  refusal: busy ? "Busy." : null,
});
const preview = (over: Partial<DeletePreviewDto> = {}): DeletePreviewDto => ({
  conversations: [talk(1)],
  messages: 1,
  files: 0,
  workItems: 0,
  spentToday: [],
  chat: false,
  ...over,
});

test("one Conversation: only the lines that apply", () => {
  const lines = deleteLines({ id: 1 }, preview());
  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe(
    "“Talk 1” will be deleted with its 1 message, and the Foreman's logs and sessions for it. This cannot be undone.",
  );
  expect(lines[1]).toMatch(/^Database backups made before now/);
});

test("an archive: its total, what stays, the spend per factory and the busy ones", () => {
  const lines = deleteLines(
    { slug: "harbor" },
    preview({
      conversations: [talk(1), talk(2), talk(3, true)],
      messages: 41,
      files: 9,
      workItems: 2,
      spentToday: [
        { factory: "harbor", usd: 0.8 },
        { factory: "docs", usd: 0.4 },
      ],
      chat: true,
    }),
  );
  expect(lines).toEqual([
    "2 archived Conversations of #harbor will be deleted with their 41 messages and 9 files, and the Foreman's logs and sessions for them. This includes Conversations that Nakara archived automatically. This cannot be undone.",
    "2 Work Items made from them stay, with their own copies of the files and the transcript.",
    "Today's recorded spend drops by $1.20 (#harbor $0.80, #docs $0.40). The Daily Budget then allows that much more today.",
    "Messages already in Slack or Telegram stay there.",
    expect.stringMatching(/^Database backups/),
    "1 Conversation is busy and will be skipped.",
  ]);
  expect(deleteLines({ slug: null }, preview())[0]).toMatch(
    /^1 archived Conversation of Home will be deleted with its/,
  );
});

test("busy Conversations are never said to be deleted", () => {
  const nothing = { messages: 0 };
  expect(
    deleteLines(
      { slug: "harbor" },
      preview({ ...nothing, conversations: [talk(1, true), talk(2, true)] }),
    ),
  ).toEqual([
    "Nothing in the archive of #harbor can be deleted now.",
    expect.stringMatching(/^Database backups/),
    "2 Conversations are busy and will be skipped.",
  ]);
  // Its refusal is the dialog's own line.
  expect(
    deleteLines(
      { id: 1 },
      preview({ ...nothing, conversations: [talk(1, true)] }),
    ),
  ).toEqual([
    "“Talk 1” cannot be deleted now.",
    expect.stringMatching(/^Database backups/),
  ]);
});

const all = { unknown: [], untried: [] };

test("the result tells what is not known from what was not tried", () => {
  expect(
    deleteResult({
      deleted: [1, 2],
      skipped: [{ id: 3, reason: "rearchived" }],
      unknown: [4, 5],
      untried: [6],
    }),
  ).toEqual({
    title: "2 Conversations deleted, 1 skipped",
    description:
      "No answer came for 2 more: they may be deleted. The list shows what is left. 1 was not tried. Skipped: 1 was brought back and archived again.",
  });
});

test("the result counts what was skipped, by reason", () => {
  expect(deleteResult({ ...all, deleted: [1, 2], skipped: [] })).toEqual({
    title: "2 Conversations deleted",
  });
  expect(
    deleteResult({
      ...all,
      deleted: [1],
      skipped: [
        { id: 2, reason: "busy" },
        { id: 3, reason: "changed" },
        { id: 4, reason: "busy" },
      ],
    }),
  ).toEqual({
    title: "1 Conversation deleted, 3 skipped",
    description: "Skipped: 1 got a new message, 2 are busy.",
  });
});
