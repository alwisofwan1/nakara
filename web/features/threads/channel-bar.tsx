import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { CONFIG, useChannelCounts } from "../../app/channel-header";
import { useWaiting, useFactoryState } from "../../app/waiting";
import { useFactories } from "../../app/factory";
import { BackButton } from "../../app/phone-bar";
import { statusQuery } from "../../lib/api";
import { Icon, type IconName } from "../../ui/icons";
import { Sheet, SheetRow } from "../../ui/sheet";
import type { Filter } from "./feed";

export interface FeedFilter<F extends string> {
  value: F;
  label: string;
  count: number;
}

const FILTER_ICON: Record<string, IconName> = {
  all: "hash",
  items: "git-pull-request",
  conversations: "message-square",
  feed: "message-square",
  archived: "archive",
};

/**
 * A channel's header on a phone: Back, its name over its state, and what
 * waits there. The name opens the channel's details: what the feed shows, and
 * the channel's pages. While the feed is filtered, the state line says so.
 */
export function ChannelBar<F extends string>({
  name,
  description,
  state,
  filter,
  filters,
  onFilter,
  action,
  children,
}: {
  name: string;
  description?: ReactNode;
  state: { text: string; tone?: "bad" | "live" };
  filter: F;
  /** The first shows the whole feed. */
  filters: readonly FeedFilter<F>[];
  onFilter: (filter: F) => void;
  action?: ReactNode;
  /** The channel's pages; `close` ends the sheet. */
  children?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const chosen = filters.find(({ value }) => value === filter);
  const filtered = chosen !== undefined && chosen !== filters[0];
  return (
    <header className="phone-header">
      <BackButton />
      <button
        type="button"
        className="phone-channel"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className="phone-title">
          <span className="truncate"># {name}</span>
          <Icon name="chevron-down" className="size-icon-sm shrink-0" />
        </span>
        <span
          className="phone-header-facts"
          data-tone={filtered ? "filter" : state.tone}
        >
          {filtered ? `Showing ${chosen.label} only` : state.text}
        </span>
      </button>
      {action}
      <Sheet
        title={`# ${name}`}
        description={description}
        open={open}
        onOpenChange={setOpen}
      >
        <fieldset className="sheet-group">
          <legend className="sheet-label">Show</legend>
          {filters.map(({ value, label, count }) => (
            <label key={value} className="sheet-row">
              <input
                type="radio"
                name="feed-filter"
                className="sr-only"
                aria-label={`${label}, ${count}`}
                checked={value === filter}
                onChange={() => onFilter(value)}
                // Also when it is the current one: a tap is an answer.
                onClick={() => setOpen(false)}
              />
              <SheetRow
                icon={FILTER_ICON[value] ?? "hash"}
                label={label}
                value={count}
              />
              <Icon name="check" className="sheet-check size-avatar" />
            </label>
          ))}
        </fieldset>
        {children?.(() => setOpen(false))}
      </Sheet>
    </header>
  );
}

const DAILY = [
  { to: "/f/$slug/activity", icon: "chart", label: "Activity" },
  { to: "/f/$slug/agents", icon: "bot", label: "Agents" },
  { to: "/f/$slug/automations", icon: "zap", label: "Automations" },
] as const;

/** A factory as a channel (docs/specs/phone-redesign-3.md, 9 and 12). */
export function FactoryBar({
  slug,
  filter,
  filters,
  onFilter,
}: {
  slug: string;
  filter: Filter;
  filters: readonly FeedFilter<Filter>[];
  onFilter: (filter: Filter) => void;
}) {
  const factory = useFactories().find((f) => f.slug === slug);
  const state = useFactoryState()(slug);
  const waits = useWaiting();
  const waiting = waits.byFactory.get(slug) ?? 0;
  const counts = useChannelCounts(slug);
  const errors = useQuery(statusQuery).data?.factories.find(
    (f) => f.slug === slug,
  );
  const value: Record<string, ReactNode> = {
    Agents: counts.agents,
    Automations: counts.automations,
    Connectors: counts.connectors || undefined,
    Definition: counts.problems
      ? `${counts.problems} ${counts.problems === 1 ? "problem" : "problems"}`
      : undefined,
  };
  return (
    <ChannelBar
      name={slug}
      description={factory?.description}
      state={state}
      filter={filter}
      filters={filters}
      onFilter={onFilter}
      action={
        waiting > 0 && (
          <Link
            // Setup and lessons are only in the list.
            to={
              waits.decisions.some(({ factory }) => factory === slug)
                ? "/catch-up"
                : "/inbox"
            }
            search={{ factory: slug }}
            className="phone-waiting"
          >
            {waiting} {waiting === 1 ? "needs you" : "need you"}
          </Link>
        )
      }
    >
      {(close) => (
        <nav className="sheet-group" aria-label="Factory pages">
          {[...DAILY, ...CONFIG].map(({ to, icon, label }) => (
            <Link
              key={to}
              to={to}
              params={{ slug }}
              className="sheet-row"
              onClick={close}
            >
              <SheetRow
                icon={icon}
                label={label}
                value={value[label]}
                bad={label === "Definition" && errors?.loaded === false}
              />
            </Link>
          ))}
        </nav>
      )}
    </ChannelBar>
  );
}
