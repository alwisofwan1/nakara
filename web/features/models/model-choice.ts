import type { HarnessKind, ModelOption } from "../../../src/web/api.ts";
import { harnessInfo, isHarness } from "./harnesses";

/** A harness, model and reasoning effort, as a definition file stores them; null is unset. */
export interface ModelChoice {
  harness: string | null;
  model: string | null;
  effort: string | null;
}

/** Nothing set: what the agent inherits decides. */
export const INHERIT: ModelChoice = {
  harness: null,
  model: null,
  effort: null,
};
export const isInherited = (choice: ModelChoice) =>
  choice.harness === null && choice.model === null;

/**
 * The harness a choice runs on, as the loader resolves it: Warp's `claude-code`
 * and harnesses that run on Warp only are Claude Code, and a model without a
 * harness is Warp's shorthand, which is Qwen for a qwen model.
 */
export function harnessOf(
  { harness, model }: Pick<ModelChoice, "harness" | "model">,
  /** The harness an unset choice inherits. */
  inherited = "claude",
): HarnessKind {
  if (harness === null && model !== null)
    return model.toLowerCase().startsWith("qwen") ? "qwen" : "claude";
  const kind = harness ?? inherited;
  return isHarness(kind) ? kind : "claude";
}

const EFFORT_LABEL: Record<string, string> = { xhigh: "Extra High" };
export const effortLabel = (effort: string) =>
  EFFORT_LABEL[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);

/** A set choice as people say it: the CLI's name for the model, else its id. */
export function modelLabel(
  choice: ModelChoice,
  models: readonly ModelOption[] = [],
): string {
  if (choice.model === null) return harnessInfo(harnessOf(choice)).own.label;
  return models.find((m) => m.id === choice.model)?.label ?? choice.model;
}

/** The models whose name or id has the search, and the search itself when it is no listed id. */
export function searchModels(models: readonly ModelOption[], search: string) {
  const typed = search.trim();
  const query = typed.toLowerCase();
  return {
    shown: models.filter((m) =>
      `${m.label}\n${m.id}`.toLowerCase().includes(query),
    ),
    typed: typed && !models.some((m) => m.id === typed) ? typed : null,
  };
}

/** Choose `model`; the effort stays when the new model has it. */
export function chooseModel(
  current: ModelChoice,
  harness: HarnessKind,
  model: string | null,
  models: readonly ModelOption[] = [],
): ModelChoice {
  const efforts = models.find((m) => m.id === model)?.efforts ?? [];
  const keep = current.effort !== null && efforts.includes(current.effort);
  return { harness, model, effort: keep ? current.effort : null };
}
