import { describe, expect, it } from "vitest";
import { newLineBefore, readUpTo } from "./unread";

const m = (id: number, author: string) => ({ id, author });

describe("reading a Conversation (#183)", () => {
  it("puts the New line above the first unread message the Operator did not write", () => {
    const messages = [
      m(1, "operator"),
      m(2, "foreman"),
      m(3, "operator"),
      m(4, "nakara"),
      m(5, "foreman"),
    ];
    expect(newLineBefore(messages, 2)).toBe(4);
    expect(newLineBefore(messages, 0)).toBe(2);
    // All read, or the mark not known yet: no line.
    expect(newLineBefore(messages, 5)).toBeUndefined();
    expect(newLineBefore(messages, undefined)).toBeUndefined();
    // Only the Operator's own message is new: no line.
    expect(newLineBefore([m(1, "foreman"), m(2, "operator")], 1)).toBe(
      undefined,
    );
  });

  it("marks read up to the last message only when it is past the mark", () => {
    expect(readUpTo([m(1, "operator"), m(2, "foreman")], 1)).toBe(2);
    expect(readUpTo([m(1, "operator"), m(2, "foreman")], 2)).toBeUndefined();
    expect(readUpTo([], 0)).toBeUndefined();
  });
});
