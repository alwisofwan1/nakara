import { describe, expect, it } from "vitest";
import {
  type Attachment,
  canSendWith,
  FILE_MAX_BYTES,
  fileSize,
  pastedName,
  readyIds,
  refusedBefore,
} from "./attachments";

const file = (state: Attachment["state"], id = 1): Attachment =>
  state === "ready"
    ? { key: `${id}`, name: "a.png", bytes: 1, preview: null, state, id }
    : state === "refused"
      ? {
          key: `${id}`,
          name: "a.png",
          bytes: 1,
          preview: null,
          state,
          reason: "x",
        }
      : { key: `${id}`, name: "a.png", bytes: 1, preview: null, state };

describe("attachments", () => {
  it("names a size as a chip shows it", () => {
    expect(fileSize(800)).toBe("800 B");
    expect(fileSize(240 * 1024)).toBe("240 KB");
    expect(fileSize(1.25 * 1024 * 1024)).toBe("1.3 MB");
  });

  it("refuses an eleventh file, an empty one and one over 10 MB before uploading", () => {
    expect(refusedBefore({ name: "a.png", size: 10 }, 10)).toMatch(
      /at most 10 files/,
    );
    expect(refusedBefore({ name: "a.txt", size: 0 }, 0)).toBe(
      "a.txt: the file is empty.",
    );
    expect(
      refusedBefore({ name: "b.png", size: FILE_MAX_BYTES + 1 }, 0),
    ).toMatch(/b\.png: it is larger than 10 MB/);
    expect(refusedBefore({ name: "c.png", size: 10 }, 9)).toBeNull();
  });

  it("names a pasted screenshot by when it was pasted, and keeps a real name", () => {
    const at = new Date(2026, 11, 20, 9, 5, 7);
    expect(pastedName({ name: "image.png", type: "image/png" }, at)).toBe(
      "Pasted 2026-12-20 09.05.07.png",
    );
    expect(pastedName({ name: "", type: "image/jpeg" }, at)).toBe(
      "Pasted 2026-12-20 09.05.07.jpg",
    );
    expect(pastedName({ name: "error.log", type: "text/plain" }, at)).toBe(
      "error.log",
    );
  });

  it("sends with text or an uploaded file, never while one uploads", () => {
    expect(canSendWith("", [])).toBe(false);
    expect(canSendWith("hi", [])).toBe(true);
    expect(canSendWith("", [file("ready")])).toBe(true);
    expect(canSendWith("", [file("refused")])).toBe(false);
    expect(canSendWith("hi", [file("ready"), file("uploading", 2)])).toBe(
      false,
    );
    expect(
      readyIds([file("ready", 3), file("refused", 4), file("ready", 5)]),
    ).toEqual([3, 5]);
  });
});
