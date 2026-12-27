import { describe, expect, it } from "vitest";
import { composerExpanded, composerTall, workChip } from "./composer-layout";

describe("composerExpanded", () => {
  const rest = { focused: false, text: "", files: 0, mode: "ask" as const };
  it("is one row at rest", () => {
    expect(composerExpanded(rest)).toBe(false);
  });
  it("opens for focus, text, a file or New work", () => {
    expect(composerExpanded({ ...rest, focused: true })).toBe(true);
    expect(composerExpanded({ ...rest, text: "a" })).toBe(true);
    expect(composerExpanded({ ...rest, files: 1 })).toBe(true);
    expect(composerExpanded({ ...rest, mode: "work" })).toBe(true);
  });
});

describe("composerTall", () => {
  it("is one row until the text wraps or breaks", () => {
    expect(composerTall({ text: "a", wrapsFrom: null })).toBe(false);
    expect(composerTall({ text: "a\nb", wrapsFrom: null })).toBe(true);
    expect(composerTall({ text: "12345", wrapsFrom: 5 })).toBe(true);
  });
  it("stays tall until the text is shorter than what wrapped", () => {
    expect(composerTall({ text: "123456", wrapsFrom: 5 })).toBe(true);
    expect(composerTall({ text: "1234", wrapsFrom: 5 })).toBe(false);
    expect(composerTall({ text: "", wrapsFrom: 0 })).toBe(false);
  });
});

describe("workChip", () => {
  const at = { answering: false, pending: false, keyboardOpen: false };
  it("can be pressed between answers", () => {
    expect(workChip(at)).toBe("enabled");
  });
  it("is disabled while the Foreman answers or it is being sent", () => {
    expect(workChip({ ...at, answering: true })).toBe("disabled");
    expect(workChip({ ...at, pending: true })).toBe("disabled");
  });
  it("hides over the keyboard", () => {
    expect(workChip({ ...at, answering: true, keyboardOpen: true })).toBe(
      "hidden",
    );
  });
});
