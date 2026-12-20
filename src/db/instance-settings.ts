import type { Store } from "../db.ts";

/** Where the Operator's concurrency lives in kv; absent means the environment default. */
export const CONCURRENCY_KEY = "settings:concurrency";
/** The range the Operator may save; `NAKARA_CONCURRENCY` itself is not bounded by it. */
export const CONCURRENCY_MIN = 1;
export const CONCURRENCY_MAX = 10;

/** The instance's agent run slots: the effective value, the saved one, and the default it falls back to. */
export interface ConcurrencySetting {
  concurrency: number;
  /** The Operator's value; null uses the default. */
  saved: number | null;
  /** `NAKARA_CONCURRENCY`. */
  default: number;
}

const savedValue = (store: Store): number | null => {
  const raw = store.getKv(CONCURRENCY_KEY);
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isInteger(value) &&
    value >= CONCURRENCY_MIN &&
    value <= CONCURRENCY_MAX
    ? value
    : null;
};

/**
 * How many agent runs may run at once, across every factory. A saved value
 * wins; none means `fallback` (`NAKARA_CONCURRENCY`), as ADR-0006 rule 1 has
 * it for factory limits.
 */
export function concurrencySetting(
  store: Store,
  fallback: number,
): ConcurrencySetting {
  const saved = savedValue(store);
  return { concurrency: saved ?? fallback, saved, default: fallback };
}

/** Save the instance's concurrency; null returns to the environment default. */
export function saveConcurrency(store: Store, value: number | null): void {
  if (value === null) {
    store.repos.kv.deleteKv(CONCURRENCY_KEY);
    store.notify({ type: "status", id: "global" });
  } else store.setKv(CONCURRENCY_KEY, String(value));
}

/** Where the Operator's auto-archive days live in kv (#183); absent means the default. */
export const ARCHIVE_DAYS_KEY = "settings:conversation-archive-days";
/** Idle Conversations are archived after this many days unless the Operator says otherwise. */
export const ARCHIVE_DAYS_DEFAULT = 7;
/** The range the Operator may save; 0 turns auto-archive off. */
export const ARCHIVE_DAYS_MIN = 0;
export const ARCHIVE_DAYS_MAX = 365;

/** After how many idle days a Conversation is archived: the effective value, the saved one, the default. */
export interface ArchiveDaysSetting {
  days: number;
  /** The Operator's value; null uses the default. */
  saved: number | null;
  default: number;
}

export function archiveDaysSetting(store: Store): ArchiveDaysSetting {
  const raw = store.getKv(ARCHIVE_DAYS_KEY);
  const value = raw === undefined ? Number.NaN : Number(raw);
  const saved =
    Number.isInteger(value) &&
    value >= ARCHIVE_DAYS_MIN &&
    value <= ARCHIVE_DAYS_MAX
      ? value
      : null;
  return {
    days: saved ?? ARCHIVE_DAYS_DEFAULT,
    saved,
    default: ARCHIVE_DAYS_DEFAULT,
  };
}

/** Save the auto-archive days; null returns to the default. */
export function saveArchiveDays(store: Store, value: number | null): void {
  if (value === null) store.repos.kv.deleteKv(ARCHIVE_DAYS_KEY);
  else store.setKv(ARCHIVE_DAYS_KEY, String(value));
}

/**
 * Archive the Conversations idle longer than the setting (#183); 0 days
 * archives none. Returns the ids it archived.
 */
export function archiveIdleConversations(
  store: Store,
  at: Date = new Date(),
): number[] {
  const { days } = archiveDaysSetting(store);
  if (days === 0) return [];
  return store.repos.conversations.archiveIdle(
    new Date(at.getTime() - days * 86_400_000).toISOString(),
  );
}

/** Whether GitHub webhooks are on (#187): off unless the Operator turns them on. */
export const WEBHOOKS_KEY = "settings:github-webhooks";
/** With webhooks on, the poll only reconciles, this often (#187, Q2). */
export const WEBHOOK_POLL_SECONDS = 600;

export const webhooksOn = (store: Store) => store.getKv(WEBHOOKS_KEY) === "1";

export function saveWebhooks(store: Store, on: boolean): void {
  if (on) store.setKv(WEBHOOKS_KEY, "1");
  else store.repos.kv.deleteKv(WEBHOOKS_KEY);
}

/** How often the GitHub poll runs: every `pollSeconds`, or only to reconcile with webhooks on. */
export const pollInterval = (store: Store, pollSeconds: number) =>
  webhooksOn(store) ? Math.max(pollSeconds, WEBHOOK_POLL_SECONDS) : pollSeconds;
