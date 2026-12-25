import { describe, expect, it } from "vitest";
import type { ModelOption } from "../../../src/web/api.ts";
import { HARNESSES, isListed } from "./harnesses";
import {
  chooseModel,
  effortLabel,
  harnessOf,
  INHERIT,
  modelLabel,
  searchModels,
} from "./model-choice";

const model = (id: string, label: string, efforts: string[]): ModelOption => ({
  id,
  label,
  description: "",
  efforts,
  defaultEffort: null,
});
const models = [
  model("opus", "Opus 5.5", ["low", "high", "max"]),
  model("claude-haiku-4-5", "Haiku 4.5", []),
];

describe("the harness of a choice", () => {
  it("is the one it names; what runs on Warp only is Claude Code", () => {
    for (const harness of HARNESSES)
      expect(harnessOf({ harness, model: null }, "codex")).toBe(harness);
    for (const harness of ["claude-code", "oz"])
      expect(harnessOf({ harness, model: null }, "codex")).toBe("claude");
  });
  it("is the inherited one when nothing is set", () => {
    expect(harnessOf(INHERIT)).toBe("claude");
    expect(harnessOf(INHERIT, "codex")).toBe("codex");
  });
  it("follows the model shorthand, whatever the default is", () => {
    expect(harnessOf({ harness: null, model: "opus" }, "codex")).toBe("claude");
    expect(harnessOf({ harness: null, model: "Qwen3" }, "codex")).toBe("qwen");
  });
});

it("only qwen has no model list", () => {
  expect(HARNESSES.filter((h) => !isListed(h))).toEqual(["qwen"]);
});

it("names a choice by the CLI's label, else its id, else the harness", () => {
  const claude = { ...INHERIT, harness: "claude" };
  expect(modelLabel({ ...claude, model: "opus" }, models)).toBe("Opus 5.5");
  expect(modelLabel({ ...claude, model: "opus" })).toBe("opus");
  expect(modelLabel(claude)).toBe("Claude default");
  expect(modelLabel({ ...INHERIT, harness: "qwen" })).toBe(
    "Qwen (gateway model)",
  );
  expect(["xhigh", "minimal"].map(effortLabel)).toEqual([
    "Extra High",
    "Minimal",
  ]);
});

it("searches names and ids, and offers an id that is not listed", () => {
  expect(searchModels(models, "")).toEqual({ shown: models, typed: null });
  expect(searchModels(models, " HAIKU ")).toEqual({
    shown: [models[1]],
    typed: "HAIKU",
  });
  expect(searchModels(models, "opus").typed).toBeNull();
  expect(searchModels(models, "gpt-x")).toEqual({ shown: [], typed: "gpt-x" });
});

it("keeps the effort only when the new model has it", () => {
  const current = { harness: "codex", model: "gpt-x", effort: "high" };
  expect(chooseModel(current, "claude", "opus", models)).toEqual({
    harness: "claude",
    model: "opus",
    effort: "high",
  });
  for (const id of ["claude-haiku-4-5", "typed-id", null])
    expect(chooseModel(current, "claude", id, models).effort).toBeNull();
});
