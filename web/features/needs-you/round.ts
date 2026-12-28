// One round of Catch up (docs/specs/phone-redesign-3.md, 24 to 28): the cards it
// opened with, where the Operator is, and what they decided.
import { useCallback, useSyncExternalStore } from "react";
import type { InboxEntryDto } from "../../../src/web/api.ts";
import { entryKey } from "./needs-you";

export interface Round {
  /** Fixed when it opens: what comes later does not move the cards. */
  cards: readonly InboxEntryDto[];
  at: number;
  /** What was decided in it, by the card's key. */
  decided: Readonly<Record<string, { doing: string; done: string }>>;
}

export const startRound = (cards: readonly InboxEntryDto[]): Round => ({
  cards,
  at: 0,
  decided: {},
});

/** Past this card, if the Operator is still on it. */
export const pass = (round: Round, key: string): Round => {
  const card = round.cards[round.at];
  return card && entryKey(card) === key
    ? { ...round, at: round.at + 1 }
    : round;
};

export const decided = (
  round: Round,
  key: string,
  what: { doing: string; done: string },
): Round => ({ ...round, decided: { ...round.decided, [key]: what } });

/** The server refused it: it waits again, and the round goes on. */
export const refused = (round: Round, key: string): Round => {
  const { [key]: _, ...rest } = round.decided;
  return { ...round, decided: rest };
};

/** Back to the card whose decision was undone. */
export const undone = (round: Round, key: string): Round => {
  const at = round.cards.findIndex((card) => entryKey(card) === key);
  return { ...refused(round, key), at: at < 0 ? round.at : at };
};

/** How the round ended, against what waits now. */
export function outcome(round: Round, waiting: ReadonlySet<string>) {
  const keys = new Set(round.cards.map(entryKey));
  return {
    decided: round.cards.flatMap((card) => {
      const what = round.decided[entryKey(card)];
      return what ? [{ card, ...what }] : [];
    }),
    /** Passed without a decision, and still waiting. */
    skipped: round.cards.filter((card) => {
      const key = entryKey(card);
      return !round.decided[key] && waiting.has(key);
    }).length,
    arrived: [...waiting].filter((key) => !keys.has(key)).length,
  };
}

// A round belongs to its history entry, so Back from a thread finds the same
// card. A reload starts a new one.
const rounds = new Map<string, Round>();
const watchers = new Set<() => void>();
const KEPT = 5;

export function changeRound(id: string, change: (round: Round) => Round) {
  const round = rounds.get(id);
  if (!round) return;
  rounds.set(id, change(round));
  for (const watcher of watchers) watcher();
}

export function openRound(id: string, cards: readonly InboxEntryDto[]) {
  if (rounds.has(id)) return;
  rounds.set(id, startRound(cards));
  for (const old of [...rounds.keys()].slice(0, -KEPT)) rounds.delete(old);
  for (const watcher of watchers) watcher();
}

const subscribe = (watcher: () => void) => {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
};
export const useRound = (id: string): Round | undefined =>
  useSyncExternalStore(
    subscribe,
    useCallback(() => rounds.get(id), [id]),
  );
