import type { Tone } from "../../src/web/api.ts";

/** Tile and chip colours per view-model tone. */
export const TONE: Record<Tone, string> = {
  muted: "bg-soft text-muted",
  accent: "bg-accent-soft text-accent",
  attention: "bg-attn-soft text-attn",
  building: "bg-building-soft text-building",
  reviewing: "bg-reviewing-soft text-reviewing",
  handoff: "bg-ok-soft text-ok",
  bad: "bg-bad-soft text-bad",
};
export const TONE_TEXT: Record<Tone, string> = {
  muted: "text-muted",
  accent: "text-accent",
  attention: "text-attn",
  building: "text-building",
  reviewing: "text-reviewing",
  handoff: "text-ok",
  bad: "text-bad",
};
export const TONE_FILL: Record<Tone, string> = {
  muted: "bg-muted",
  accent: "bg-accent",
  attention: "bg-attn",
  building: "bg-building",
  reviewing: "bg-reviewing",
  handoff: "bg-ok",
  bad: "bg-bad",
};
