// Reports (#146): what the factories did and what waits on the Operator,
// read from their data with no model run. `/report` posts one in a
// Conversation, and the daily digest posts the all-factories one to Home.
import type { Conversation, ConversationMessage, Store } from "../db.ts";
import { utcDay } from "../domain/policy.ts";
import { readInbox } from "./inbox.ts";

export interface ReportStatsDto {
  /** Work Items whose pull request merged today (UTC). */
  mergedToday: number;
  /** Everything in the Inbox: what waits on the Operator. */
  waiting: number;
  /** Runs running now, Conversation Turns included. */
  liveRuns: number;
  /** Today's spend (UTC day) against the Daily Budget. */
  spentTodayUsd: number;
  /** The Daily Budget; null when a factory in scope has no cap. */
  capUsd: number | null;
}

export interface ReportFactoryDto {
  slug: string;
  name: string;
  /** One line: merges, what needs the Operator, runs and spend today. */
  summary: string;
  /** Every Work Item closed in the week over its merges; null without one. */
  costPerMergedPr: { thisWeekUsd: number | null; lastWeekUsd: number | null };
}

export interface ReportDto {
  scope: "factory" | "all";
  /** The factory's slug; null for all factories. */
  factory: string | null;
  /** When it was read. */
  at: string;
  stats: ReportStatsDto;
  factories: ReportFactoryDto[];
  /** The Work Items that need the Operator, as the Inbox lists them. */
  needsYou: { itemId: number; factory: string; title: string; label: string }[];
}

const DAY = 24 * 3_600_000;
const usd = (n: number) => `$${n.toFixed(2)}`;

/** Monday 00:00 UTC of now's week, and of the week before. */
function weeks(now: Date): { thisWeek: string; lastWeek: string } {
  const today = Date.parse(utcDay(now).start);
  const monday = today - ((now.getUTCDay() + 6) % 7) * DAY;
  return {
    thisWeek: new Date(monday).toISOString(),
    lastWeek: new Date(monday - 7 * DAY).toISOString(),
  };
}

/** The report of one factory, or of every factory when factoryId is omitted. */
export function readReport(
  store: Store,
  scope: { factoryId?: number },
  now: Date = new Date(),
): ReportDto {
  const all = store.repos.factories.factories();
  const inScope = all.filter(
    (f) => scope.factoryId === undefined || f.id === scope.factoryId,
  );
  const today = utcDay(now).start;
  const { thisWeek, lastWeek } = weeks(now);
  const at = now.toISOString();
  const statsOf = (
    factoryId: number | undefined,
    waiting?: number,
  ): ReportStatsDto => {
    const ids = inScope
      .filter((f) => factoryId === undefined || f.id === factoryId)
      .map((f) => f.id);
    const caps = ids.map(
      (id) => store.repos.factorySettings.dailyBudget(id).usd,
    );
    return {
      mergedToday: store.repos.items.mergedSince(today, factoryId),
      waiting: waiting ?? readInbox(store, { factoryId }, now).counts.all,
      liveRuns: store.repos.runs.liveCount(factoryId),
      spentTodayUsd: ids.reduce(
        (sum, id) => sum + store.repos.runs.spentSince(id, today),
        0,
      ),
      capUsd: caps.some((c) => c === null)
        ? null
        : caps.reduce<number>((sum, c) => sum + (c ?? 0), 0),
    };
  };
  const perMerge = (from: string, to: string, factoryId: number) => {
    const week = store.repos.items.closedBetween(from, to, factoryId);
    return week.merged ? week.costUsd / week.merged : null;
  };
  const inbox = readInbox(store, { factoryId: scope.factoryId }, now);
  const stats = statsOf(scope.factoryId, inbox.counts.all);
  return {
    scope: scope.factoryId === undefined ? "all" : "factory",
    factory: scope.factoryId === undefined ? null : (inScope[0]?.slug ?? null),
    at,
    stats,
    factories: inScope.map((f) => {
      // One factory's report: its row has the same numbers.
      const s = scope.factoryId === undefined ? statsOf(f.id) : stats;
      return {
        slug: f.slug,
        name: f.name,
        summary: [
          `${s.mergedToday} merged today`,
          `${s.waiting} needs you`,
          s.liveRuns ? `${s.liveRuns} running` : "nothing running",
          s.capUsd === null
            ? `${usd(s.spentTodayUsd)} today`
            : `${usd(s.spentTodayUsd)} of ${usd(s.capUsd)} today`,
        ].join(" · "),
        costPerMergedPr: {
          thisWeekUsd: perMerge(thisWeek, at, f.id),
          lastWeekUsd: perMerge(lastWeek, thisWeek, f.id),
        },
      };
    }),
    needsYou: inbox.entries.map((e) => ({
      itemId: e.itemId,
      factory: e.factory,
      title: e.title,
      label: e.label,
    })),
  };
}

/** Words that ask for a number the report has (#147): Home answers them without a model. */
const NUMBER_QUESTION =
  /\b(how (many|much)|count|number of|spen[dt]|costs?|budget|merged|waiting|running|live runs?|today|this week|berapa)\b/i;

/** Whether a Home message naming no Foreman asks for the report's numbers. */
export const isNumberQuestion = (message: string) =>
  NUMBER_QUESTION.test(message);

/** The Operator's command for a report, in any composer. */
export const isReportCommand = (message: string) =>
  message.trim().toLowerCase() === "/report";

/**
 * Post a report card in a Conversation as a `nakara` Message: its factory's
 * report, or every factory's at Home. No Run starts and nothing is spent.
 */
export function postReport(
  store: Store,
  conversation: Conversation,
  now: Date = new Date(),
): ConversationMessage {
  const report = readReport(
    store,
    { factoryId: conversation.factory_id ?? undefined },
    now,
  );
  return store.repos.conversations.addMessage(conversation.id, {
    author: "nakara",
    body: "Report",
    meta: { report },
  });
}
