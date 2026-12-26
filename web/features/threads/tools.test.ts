import { describe, expect, it } from "vitest";

import {
  connectorProblems,
  toolLabel,
  toolNoun,
  toolsLine,
  toolsOf,
} from "./tools";

describe("toolLabel", () => {
  it("drops Nakara's own server and names a Connector's (#188)", () => {
    expect(toolLabel("mcp__nakara__list_work_items")).toBe("list work items");
    expect(toolLabel("mcp__sentry__search_issues")).toBe(
      "sentry · search issues",
    );
    expect(toolLabel("Read")).toBe("read");
  });
});

describe("connectorProblems", () => {
  it("lists the Connectors a turn could not read, ignoring the rest", () => {
    expect(
      connectorProblems({
        connectors: [
          { connector: "sentry", offered: ["search_issues"], withheld: [] },
          {
            connector: "linear",
            offered: [],
            withheld: [],
            error: "secret LINEAR_KEY not in /s",
          },
        ],
      }),
    ).toEqual([{ connector: "linear", error: "secret LINEAR_KEY not in /s" }]);
    expect(connectorProblems(null)).toEqual([]);
  });
});

describe("toolNoun", () => {
  it.each([
    ["mcp__nakara__factory_status", "Factory status"],
    ["mcp__nakara__needs_attention", "Needs you"],
    ["mcp__nakara__list_work_items", "Work Items"],
    ["mcp__nakara__get_work_item", "Work Item detail"],
    ["mcp__nakara__list_pull_requests", "Pull requests"],
    ["mcp__nakara__github_status", "GitHub status"],
    ["mcp__nakara__search_conversations", "Past Conversations"],
    ["mcp__nakara__get_conversation", "Conversation detail"],
    ["mcp__nakara__offer_work_item", "Work Item offer"],
    ["mcp__nakara__offer_actions", "Action offer"],
    ["Read", "Files"],
    ["Grep", "Code search"],
    ["Glob", "File names"],
    ["Bash", "Commands"],
  ])("names %s", (tool, noun) => {
    expect(toolNoun(tool)).toBe(noun);
  });
  it("keeps a Connector's name and an unknown tool's label", () => {
    expect(toolNoun("mcp__sentry__search_issues")).toBe(
      "sentry · search issues",
    );
    expect(toolNoun("WebFetch")).toBe("webfetch");
    expect(toolNoun("constructor")).toBe("constructor");
  });
});

describe("toolsLine", () => {
  it("lists a stored answer's tools, most used first", () => {
    const tools = toolsOf({
      tools: { mcp__nakara__list_work_items: 1, Read: 3 },
    });
    expect(toolsLine(tools)).toBe("Files ×3, Work Items");
    expect(toolsLine([])).toBe("");
  });
});
