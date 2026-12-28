// What the Foreman status line says (#43), from the turns the server stores
// and the deltas it streams. It never says that a tool runs now or has ended:
// the server does not send that.
import type {
  ConversationDeltaDto,
  ConversationTurnDto,
} from "../../../src/web/api.ts";
import type { LiveState } from "../../app/live-events";

export type ForemanStatus =
  | { kind: "hidden" }
  | {
      kind: "reconnecting";
      /** When the tab last heard the server; 0 for never. */
      lastEventAt: number;
      tools: string[];
    }
  | {
      kind: "stopping" | "waiting" | "working" | "writing";
      /** When the turn started; null until the turn itself is fetched. */
      since: string | null;
      /** The slug of the factory whose Foreman it is; null until known. */
      factory: string | null;
      tools: string[];
    };

const unfinished = (turn: ConversationTurnDto) =>
  turn.status === "queued" || turn.status === "running";

/**
 * The line's state; the first match wins. `delta` may come before its turn is
 * refetched, and one of a turn that has ended counts for nothing. After a
 * snapshot (`last` null) with text, it is writing: the tab cannot know better.
 */
export function foremanStatus(input: {
  turns: readonly ConversationTurnDto[];
  delta: ConversationDeltaDto | null;
  last: "tool" | "text" | null;
  live: LiveState;
  stopAccepted: boolean;
  lastEventAt: number;
}): ForemanStatus {
  const { turns, last, live, stopAccepted, lastEventAt } = input;
  const known = turns.find((t) => t.id === input.delta?.turnId);
  const delta = known && !unfinished(known) ? null : input.delta;
  const turn = delta
    ? known
    : (turns.find((t) => t.status === "running") ??
      turns.find((t) => t.status === "queued"));
  if (!turn && !delta) return { kind: "hidden" };
  const tools = delta?.tools ?? [];
  if (live === "lost") return { kind: "reconnecting", lastEventAt, tools };
  const card = {
    since: turn?.startedAt ?? null,
    factory: turn?.factory ?? null,
    tools,
  };
  if (stopAccepted) return { kind: "stopping", ...card };
  if (!delta && turn?.status === "queued") return { kind: "waiting", ...card };
  if (delta?.text && last !== "tool") return { kind: "writing", ...card };
  return { kind: "working", ...card };
}

/** What a delta added since the one before it; null when nothing, or unknown. */
export function lastChange(
  previous: ConversationDeltaDto | null,
  next: ConversationDeltaDto,
): "tool" | "text" | null {
  if (previous?.turnId !== next.turnId) return null;
  if (next.text !== previous.text) return "text";
  if (next.tools.length > previous.tools.length) return "tool";
  return null;
}

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Time since a turn started, "0:42"; a clock behind the server's reads 0:00. */
export const elapsed = (startedAt: string, now: number): string =>
  clock(now - Date.parse(startedAt));

/** Its words. `ago` ticks, so it stands apart from what is announced. */
export function statusText(
  status: Exclude<ForemanStatus, { kind: "hidden" }>,
  /** How the line names a tool. */
  noun: (tool: string) => string,
  /** At Home, the first line names the factory. */
  home: boolean,
): { first: string; main: string; note: string | null } {
  if (status.kind === "reconnecting")
    return {
      first: "Connection lost",
      main: "Reconnecting",
      note: "The Foreman may still be working.",
    };
  const foreman =
    home && status.factory ? `Foreman of #${status.factory}` : "Foreman";
  if (status.kind === "stopping")
    return {
      first: foreman,
      main: "Stopping",
      note: "What is written so far stays.",
    };
  if (status.kind === "waiting")
    return {
      first: foreman,
      main: "Waiting to start",
      note: "It has not started yet.",
    };
  const first = `${foreman} is working`;
  const used = status.tools.length;
  if (status.kind === "writing")
    return {
      first,
      main: "Writing the answer",
      note: used ? `${used} ${used === 1 ? "tool" : "tools"} used` : null,
    };
  const [latest, ...before] = status.tools.map(noun).reverse();
  return {
    first,
    main: latest ?? "No tool yet",
    note: before.length ? `Before: ${before.join(", ")}` : null,
  };
}

/**
 * The words on one line: what it does leads, and what follows gives way where
 * the line is short. At Home the factory stays named.
 */
export function lineText(
  status: Exclude<ForemanStatus, { kind: "hidden" }>,
  text: ReturnType<typeof statusText>,
  home: boolean,
): { lead: string; rest: string } {
  const { first, main, note } = text;
  if (status.kind === "working")
    return { lead: first, rest: [main, note].filter(Boolean).join(". ") };
  return {
    lead: main,
    rest: [home && status.kind !== "reconnecting" && first, note]
      .filter(Boolean)
      .join(". "),
  };
}

/** "Last update 0:38 ago."; nothing before the first event. */
export const lastUpdate = (at: number, now: number): string | null =>
  at ? `Last update ${clock(now - at)} ago.` : null;
