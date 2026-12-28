import { describe, expect, it } from "vitest";
import type {
  ConversationDeltaDto,
  ConversationTurnDto,
} from "../../../src/web/api.ts";
import {
  elapsed,
  foremanStatus,
  lastChange,
  lastUpdate,
  lineText,
  statusText,
} from "./foreman-status";
import { toolNoun } from "./tools";

const START = "2026-12-26T10:00:00.000Z";
const turn = (
  status: ConversationTurnDto["status"],
  id = 7,
  factory = "harbor",
): ConversationTurnDto => ({
  id,
  factory,
  status,
  costUsd: 0,
  startedAt: START,
  endedAt: null,
});
const delta = (
  text: string,
  tools: string[] = [],
  turnId = 7,
): ConversationDeltaDto => ({ conversationId: 1, turnId, text, tools });
const rest = {
  turns: [] as ConversationTurnDto[],
  delta: null as ConversationDeltaDto | null,
  last: null,
  live: "live" as const,
  stopAccepted: false,
  lastEventAt: 0,
};
const LIST = "mcp__nakara__list_work_items";

describe("foremanStatus, one per row of the Spec's table", () => {
  it("hidden: no unfinished turn and no delta", () => {
    expect(foremanStatus(rest).kind).toBe("hidden");
    for (const status of [
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
    ] as const)
      expect(foremanStatus({ ...rest, turns: [turn(status)] }).kind).toBe(
        "hidden",
      );
  });
  it("reconnecting: the live stream is lost, whatever else is true", () => {
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("running")],
        delta: delta("Hi", ["Read"]),
        live: "lost",
        stopAccepted: true,
        lastEventAt: 5,
      }),
    ).toEqual({ kind: "reconnecting", lastEventAt: 5, tools: ["Read"] });
    // With nothing unfinished there is nothing to reconnect to.
    expect(foremanStatus({ ...rest, live: "lost" }).kind).toBe("hidden");
  });
  it("stopping: this tab's Stop was accepted", () => {
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("running")],
        delta: delta("Hi"),
        stopAccepted: true,
      }).kind,
    ).toBe("stopping");
  });
  it("waiting: queued, none running, no delta", () => {
    expect(foremanStatus({ ...rest, turns: [turn("queued")] })).toEqual({
      kind: "waiting",
      since: START,
      factory: "harbor",
      tools: [],
    });
  });
  it("writing: the last change added text", () => {
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("running")],
        delta: delta("Hi", ["Read"]),
        last: "text",
      }).kind,
    ).toBe("writing");
  });
  it("working: a tool started last, also after some text", () => {
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("running")],
        delta: delta("Let me look.", [LIST, "Read"]),
        last: "tool",
      }),
    ).toMatchObject({ kind: "working", tools: [LIST, "Read"] });
  });
  it("no detail: running with no tool and no text", () => {
    expect(foremanStatus({ ...rest, turns: [turn("running")] })).toMatchObject({
      kind: "working",
      tools: [],
    });
  });
});

describe("foremanStatus, the order things arrive in", () => {
  it("takes a delta before its turn is refetched", () => {
    expect(foremanStatus({ ...rest, delta: delta("", ["Read"]) })).toEqual({
      kind: "working",
      since: null,
      factory: null,
      tools: ["Read"],
    });
    // Still queued in the cache, though it already writes.
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("queued")],
        delta: delta("", ["Read"]),
      }).kind,
    ).toBe("working");
  });
  it("ignores a delta of an ended turn", () => {
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("succeeded")],
        delta: delta("Done", ["Read"]),
      }).kind,
    ).toBe("hidden");
    // The next turn waits, and does not inherit its tools.
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("succeeded"), turn("queued", 8)],
        delta: delta("Done", ["Read"]),
      }),
    ).toMatchObject({ kind: "waiting", tools: [] });
  });
  it("reads a reconnect snapshot with text as writing", () => {
    expect(
      foremanStatus({
        ...rest,
        turns: [turn("running")],
        delta: delta("Two", ["Read"]),
        last: null,
      }).kind,
    ).toBe("writing");
  });
  it("names the running factory of two at Home", () => {
    const status = foremanStatus({
      ...rest,
      turns: [turn("queued", 8, "default"), turn("running", 7, "harbor")],
    });
    expect(status).toMatchObject({ kind: "working", factory: "harbor" });
    if (status.kind === "hidden") throw new Error("hidden");
    expect(statusText(status, toolNoun, true).first).toBe(
      "Foreman of #harbor is working",
    );
    expect(statusText(status, toolNoun, false).first).toBe(
      "Foreman is working",
    );
  });
});

describe("lastChange", () => {
  it("tells text from a new tool", () => {
    expect(lastChange(delta("a"), delta("ab"))).toBe("text");
    expect(lastChange(delta("a"), delta("a", ["Read"]))).toBe("tool");
  });
  it("knows nothing for a first snapshot, or another turn's", () => {
    expect(lastChange(null, delta("a", ["Read"]))).toBeNull();
    expect(lastChange(delta("a", [], 6), delta("ab"))).toBeNull();
  });
  it("sees no change in a repeated tool, which sends the same names", () => {
    expect(lastChange(delta("a", ["Read"]), delta("a", ["Read"]))).toBeNull();
  });
});

describe("elapsed", () => {
  it("counts minutes and seconds", () => {
    expect(elapsed(START, Date.parse(START) + 42_900)).toBe("0:42");
    expect(elapsed(START, Date.parse(START) + 63_000)).toBe("1:03");
  });
  it("never goes below 0:00 with a clock behind the server", () => {
    expect(elapsed(START, Date.parse(START) - 9_000)).toBe("0:00");
  });
});

describe("statusText", () => {
  const card = { since: START, factory: "harbor" };
  it("names the newest tool, then the earlier ones", () => {
    expect(
      statusText(
        { kind: "working", ...card, tools: [LIST, "Read", "Grep"] },
        toolNoun,
        false,
      ),
    ).toEqual({
      first: "Foreman is working",
      main: "Code search",
      note: "Before: Files, Work Items",
    });
    expect(
      statusText({ kind: "working", ...card, tools: [] }, toolNoun, false),
    ).toMatchObject({ main: "No tool yet", note: null });
  });
  it("counts the tools while it writes", () => {
    const note = (tools: string[]) =>
      statusText({ kind: "writing", ...card, tools }, toolNoun, false).note;
    expect(note([])).toBeNull();
    expect(note(["Read"])).toBe("1 tool used");
    expect(note(["Read", "Grep"])).toBe("2 tools used");
  });
});

describe("lineText", () => {
  const card = { since: START, factory: "harbor", tools: [LIST, "Read"] };
  const line = (
    kind: "working" | "writing" | "stopping" | "waiting",
    home = false,
  ) => {
    const status = { kind, ...card };
    return lineText(status, statusText(status, toolNoun, home), home);
  };
  it("leads with who works, then the tools", () => {
    expect(line("working")).toEqual({
      lead: "Foreman is working",
      rest: "Files. Before: Work Items",
    });
  });
  it("leads with the state otherwise, and names the factory at Home", () => {
    expect(line("writing")).toEqual({
      lead: "Writing the answer",
      rest: "2 tools used",
    });
    expect(line("writing", true).rest).toBe(
      "Foreman of #harbor is working. 2 tools used",
    );
    expect(line("stopping").lead).toBe("Stopping");
    expect(line("waiting").lead).toBe("Waiting to start");
  });
});

describe("lastUpdate", () => {
  it("says how long ago, or nothing before the first event", () => {
    expect(lastUpdate(1_000, 39_000)).toBe("Last update 0:38 ago.");
    expect(lastUpdate(0, 39_000)).toBeNull();
  });
});
