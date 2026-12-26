import { expect, test } from "vitest";
import { githubRef, markdownBlocks, splitUrls } from "./markdown-text";

test("GitHub pull requests, issues and commits get short names", () => {
  const at = "https://github.com/acme/shop-web";
  expect(githubRef(`${at}/pull/266`)).toEqual({
    kind: "pull",
    label: "shop-web#266",
  });
  expect(githubRef(`${at}/issues/7#issuecomment-1`)?.label).toBe("shop-web#7");
  expect(githubRef(`${at}/commit/9f3c2a1b77`)?.label).toBe("shop-web@9f3c2a1");
  for (const url of [at, `${at}/pull/266/files`, "https://example.com/pull/1"])
    expect(githubRef(url)).toBeNull();
});

test("blocks cut at blank lines and lose no text", () => {
  expect(markdownBlocks("One\ntwo\n\nThree\n\n# Four")).toEqual([
    "One\ntwo\n",
    "Three\n",
    "# Four",
  ]);
  expect(markdownBlocks("")).toEqual([]);
});

test("a loose list, a fence and an indented part stay whole", () => {
  for (const text of [
    "1. one\n\n2. two\n\n   more of two",
    "```ts\na\n\nb\n```",
    "````md\n```\n\nstill code\n```\n\nmore\n````",
    "```\nan open fence\n\nstill streams",
  ])
    expect(markdownBlocks(text)).toEqual([text]);
});

test("text with a link definition is not cut", () => {
  const text = "See [the spec][1].\n\nMore.\n\n[1]: https://example.com";
  expect(markdownBlocks(text)).toEqual([text]);
});

test("a URL leaves the sentence's punctuation behind", () => {
  expect(
    splitUrls("See (https://a.co/pull/2): or https://a.co/x_(y), ok"),
  ).toEqual([
    "See (",
    "https://a.co/pull/2",
    "): or ",
    "https://a.co/x_(y)",
    ", ok",
  ]);
  expect(splitUrls("none")).toEqual(["none"]);
});
