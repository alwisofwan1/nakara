import { expect, it } from "vitest";
import {
  agentColour,
  agentLetter,
  agentModel,
  agentTeam,
} from "./phone-agents";

it("agentTeam: the Foreman leads, the others follow in order", () => {
  const foreman = { name: "boss", type: "FOREMAN" };
  const spec = { name: "spec", type: "SPEC" };
  const docs = { name: "docs", type: "CUSTOM" };
  expect(agentTeam([foreman, spec, docs])).toEqual({
    foreman,
    team: [spec, docs],
  });
  expect(agentTeam([spec])).toEqual({ foreman: undefined, team: [spec] });
  expect(agentTeam([])).toEqual({ foreman: undefined, team: [] });
});

it("agentModel names the harness, and the model when one is set", () => {
  expect(agentModel({ harness: "claude", model: "opus" })).toBe(
    "claude · opus",
  );
  expect(agentModel({ harness: "claude", model: null })).toBe("claude");
});

it("agentLetter and agentColour stand for any agent", () => {
  expect(agentLetter("implement")).toBe("I");
  expect(agentLetter("")).toBe("?");
  const colours = { SPEC: "teal", CUSTOM: "slate" } as never;
  expect(agentColour("SPEC", colours)).toBe("teal");
  expect(agentColour("NEWER", colours)).toBe("slate");
});
