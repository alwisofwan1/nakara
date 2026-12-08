// A factory's Daily Budget (CONTEXT.md): at or above its cap for the UTC
// day, the factory starts no new Run until 00:00 UTC, as when it is paused;
// Runs already started finish, so a day can end above the cap by what they
// cost. A Run counts toward the day it ended, when its cost is recorded.
import type { Store } from "../db.ts";
import {
  type DailyBudgetHold,
  dailyBudgetHold,
  utcDay,
} from "../domain/policy.ts";

/** What the factory's Runs cost today, its cap (null: none), and the hold that follows. */
export interface DailySpend {
  capUsd: number | null;
  spentUsd: number;
  hold: DailyBudgetHold | null;
}

/** Today's spend of the factory against its Daily Budget; the spend is read even without a cap. */
export function dailySpend(
  store: Store,
  factoryId: number,
  now: Date,
): DailySpend {
  const capUsd = store.repos.factorySettings.dailyBudget(factoryId).usd;
  const spentUsd = store.repos.runs.spentSince(factoryId, utcDay(now).start);
  return { capUsd, spentUsd, hold: dailyBudgetHold(spentUsd, capUsd, now) };
}

/** Whether the factory's Daily Budget holds its new Runs now; without a cap, no spend is read. */
export function dailyBudgetHeld(
  store: Store,
  factoryId: number,
  now: Date,
): DailyBudgetHold | null {
  if (store.repos.factorySettings.dailyBudget(factoryId).usd === null)
    return null;
  return dailySpend(store, factoryId, now).hold;
}
