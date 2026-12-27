// What the Automations page says and shows on a phone (#44), as pure
// functions; each case is tested beside this file.
import type { automationsQuery } from "../../lib/api";
import { plural, utc } from "../../lib/format";
import type { IconName } from "../../ui/icons";

export type Automation = NonNullable<
  Awaited<
    ReturnType<NonNullable<ReturnType<typeof automationsQuery>["queryFn"]>>
  >[number]
>;
type Trigger = Automation["triggers"][number];

/** The head's main line; nothing for a page without automations. */
export const automationsHead = (
  automations: readonly Pick<Automation, "enabled">[],
): string | undefined =>
  automations.length
    ? `${automations.filter((a) => a.enabled).length} of ${automations.length} on`
    : undefined;

/** What the list's place shows. */
export type AutomationsView =
  | "loading"
  | "failed"
  | "empty"
  | "list"
  /** A refresh failed: the list as it was, with the alert above it. */
  | "stale";
export function automationsView(at: {
  loaded: boolean;
  failed: boolean;
  count: number;
}): AutomationsView {
  if (!at.loaded) return at.failed ? "failed" : "loading";
  if (at.failed) return "stale";
  return at.count ? "list" : "empty";
}

/** A trigger in a few words, as the table and the rows name it. */
export const triggerText = (
  trigger: Pick<Trigger, "cron" | "event" | "provider">,
): string =>
  trigger.cron
    ? `cron · ${trigger.cron}`
    : `${trigger.provider} · ${trigger.event.replaceAll("_", " ")}`;

/** The next run of its schedules: null when none fires, undefined without one. */
export function nextRun(
  triggers: readonly Pick<Trigger, "cron" | "nextFire">[],
): string | null | undefined {
  const schedules = triggers.filter((trigger) => trigger.cron);
  if (!schedules.length) return undefined;
  return (
    schedules
      .map((trigger) => trigger.nextFire)
      .filter((value): value is string => value !== null)
      .sort()[0] ?? null
  );
}

/** A piece of the facts line: words, an id to copy, or a count kept whole. */
export interface Fact {
  kind: "text" | "id" | "count";
  text: string;
}

/** The facts line: when it runs next or ran last, and what it has created. */
export function automationFacts(
  automation: Pick<Automation, "enabled" | "itemCount"> & {
    triggers: readonly Pick<Trigger, "cron" | "nextFire">[];
    recentItems: readonly { id: number; createdAt: string }[];
  },
): Fact[] {
  const count: Fact = {
    kind: "count",
    text: plural(automation.itemCount, "item"),
  };
  const next = nextRun(automation.triggers);
  if (next === null)
    return [{ kind: "text", text: "No match within 5 years, " }, count];
  if (next !== undefined) {
    const lead = automation.enabled ? "Next" : "Disabled, schedule next";
    return [{ kind: "text", text: `${lead} ${utc(next)}, ` }, count];
  }
  const [last] = automation.recentItems;
  if (!last) return [{ kind: "text", text: "No items yet" }];
  return [
    { kind: "text", text: "Last " },
    { kind: "id", text: `#${last.id}` },
    { kind: "text", text: `, ${utc(last.createdAt)}, ` },
    count,
  ];
}

const ICON: Record<string, IconName> = {
  github: "git-pull-request",
  schedule: "clock",
  slack: "hash",
  telegram: "message-circle",
};
/** The disc's icon: where its first trigger comes from. */
export const triggerIcon = (provider: string | undefined): IconName =>
  (provider !== undefined && Object.hasOwn(ICON, provider)
    ? ICON[provider]
    : undefined) ?? "zap";

/** The list, or, on a phone, the details or New automation in its place. */
export const showList = (at: { phone: boolean; paneOpen: boolean }): boolean =>
  !(at.phone && at.paneOpen);

/** Why Run now is off, said on the page; a phone has no pointer to ask with. */
export const showDisabledHint = (automation: { enabled: boolean }): boolean =>
  !automation.enabled;

/**
 * How the pane closes: a step back if the page still stands on the entry that
 * opening pushed; else that entry's place is taken, as after New work.
 */
export const closeBy = (at: {
  openedAt: number | undefined;
  now: number | undefined;
}): "back" | "replace" =>
  at.openedAt !== undefined && at.openedAt === at.now ? "back" : "replace";

/**
 * What the pane and the history entry owe each other. Opening pushes an entry
 * that says `pane`; an entry without it closes the pane, whichever way the
 * page came to it; and an entry that says it with nothing open is stale.
 */
export function paneStep(at: {
  phone: boolean;
  paneOpen: boolean;
  /** The current entry says `pane`. */
  entry: boolean;
  /** This opening already has its entry. */
  pushed: boolean;
}): "push" | "opened" | "close" | "clear" | null {
  if (!at.paneOpen) return at.entry ? "clear" : null;
  if (at.entry) return at.pushed ? null : "opened";
  if (at.pushed) return "close";
  return at.phone ? "push" : null;
}
