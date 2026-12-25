// The harnesses Nakara runs agents on. The loader, the scaffolder, the CLI and
// the API read this one list; the web client's table in
// web/features/models/harnesses.ts is typed by it, so a harness added here does
// not compile until the client names it too.
export const HARNESS_KINDS = ["claude", "codex", "qwen", "pi"] as const;
export type HarnessKind = (typeof HARNESS_KINDS)[number];

/** The harnesses whose CLI lists its models; qwen's gateway serves one. */
export const LISTED_HARNESSES = [
  "claude",
  "codex",
  "pi",
] as const satisfies readonly HarnessKind[];
export type ListedHarness = (typeof LISTED_HARNESSES)[number];

export const isHarnessKind = (value: string): value is HarnessKind =>
  (HARNESS_KINDS as readonly string[]).includes(value);

export const isListedHarness = (value: string): value is ListedHarness =>
  (LISTED_HARNESSES as readonly string[]).includes(value);
