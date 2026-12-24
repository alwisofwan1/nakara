import { describe, expect, it } from "vitest";
import { atFootOf, NEAR_FOOT } from "./stick-in-element";

describe("atFootOf", () => {
  it("is at the foot when scrolled to the end", () => {
    expect(
      atFootOf({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 }),
    ).toBe(true);
  });
  it("still counts a few lines above the end", () => {
    expect(
      atFootOf({
        scrollHeight: 1000,
        scrollTop: 600 - NEAR_FOOT,
        clientHeight: 400,
      }),
    ).toBe(true);
  });
  it("lets go once the Operator reads further up", () => {
    expect(
      atFootOf({
        scrollHeight: 1000,
        scrollTop: 599 - NEAR_FOOT,
        clientHeight: 400,
      }),
    ).toBe(false);
  });
});
