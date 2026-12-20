import { describe, expect, it } from "vitest";
import { remarkConversationRefs, splitRefs } from "./conversation-refs";

describe("conversation refs", () => {
  it("finds c#12 as a word, not inside another word or after #", () => {
    expect(splitRefs("lanjutkan c#12, and c#3.")).toEqual([
      { text: "lanjutkan " },
      { ref: 12, text: "c#12" },
      { text: ", and " },
      { ref: 3, text: "c#3" },
      { text: "." },
    ]);
    expect(splitRefs("abc#12 #c#4 #12")).toEqual([{ text: "abc#12 #c#4 #12" }]);
  });

  it("links refs in Markdown text, never in code or in a link's text", () => {
    const tree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: "see c#7 " },
            { type: "inlineCode", value: "c#8" },
            {
              type: "link",
              url: "https://x",
              children: [{ type: "text", value: "c#9" }],
            },
          ],
        },
      ],
    };
    remarkConversationRefs()(tree);
    expect(tree.children[0]?.children).toEqual([
      { type: "text", value: "see " },
      { type: "link", url: "/c/7", children: [{ type: "text", value: "c#7" }] },
      { type: "text", value: " " },
      { type: "inlineCode", value: "c#8" },
      {
        type: "link",
        url: "https://x",
        children: [{ type: "text", value: "c#9" }],
      },
    ]);
  });
});
