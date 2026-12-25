import type { HarnessKind, ListedHarness } from "../../../src/web/api.ts";

interface HarnessInfo<K extends HarnessKind> {
  label: string;
  /** Whether its CLI lists models, as the server knows it. */
  listed: K extends ListedHarness ? true : false;
  /** The choice of the harness without naming a model. */
  own: { label: string; hint: string };
}

/**
 * Every harness as the pages show it, in tab order. The server owns the list
 * (src/domain/harness.ts); this table does not compile when the two differ.
 */
const INFO: { [K in HarnessKind]: HarnessInfo<K> } = {
  claude: {
    label: "Claude",
    listed: true,
    own: { label: "Claude default", hint: "The model Claude Code picks." },
  },
  codex: {
    label: "Codex",
    listed: true,
    own: { label: "Codex default", hint: "The model Codex picks." },
  },
  qwen: {
    label: "Qwen",
    listed: false,
    own: {
      label: "Qwen (gateway model)",
      hint: "The gateway serves one model; its other names are aliases of it.",
    },
  },
  pi: {
    label: "Pi",
    listed: true,
    own: { label: "Pi default", hint: "The model set in pi's own settings." },
  },
};

export const HARNESSES = Object.keys(INFO) as HarnessKind[];
export const harnessInfo = (harness: HarnessKind) => INFO[harness];
export const isHarness = (value: unknown): value is HarnessKind =>
  typeof value === "string" && Object.hasOwn(INFO, value);
export const isListed = (harness: HarnessKind): harness is ListedHarness =>
  INFO[harness].listed;
