import { describe, expect, it } from "vitest";

import { connectorProblems, toolLabel } from "./tools";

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
