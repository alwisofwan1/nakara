import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import type { RunStatus } from "../../src/web/api.ts";
import { factorySearch, useFactories } from "../app/factory";
import { usePhone } from "../app/phone";
import { RunRows } from "../app/run-rows";
import { useNow } from "../features/item/item-cards";
import { runsQuery } from "../lib/api";
import { relativeTime } from "../lib/format";
import { Icon } from "../ui/icons";

/** What the agents of every factory do and did, on a phone. */
export const Route = createFileRoute("/home_/activity")({
  staticData: { title: "Activity" },
  validateSearch: (raw: Record<string, unknown>): { factory?: string } => {
    const factory = factorySearch(raw.factory);
    return factory ? { factory } : {};
  },
  component: Activity,
});

const ENDED: Record<RunStatus, string> = {
  running: "running",
  queued: "queued",
  failed: "failed",
  succeeded: "done",
  cancelled: "cancelled",
  interrupted: "interrupted",
};

function Activity() {
  const { factory } = Route.useSearch();
  const factories = useFactories();
  const { data, error } = useQuery({
    ...runsQuery({ factory }),
    placeholderData: keepPreviousData,
  });
  const runs = data?.runs ?? [];
  const working = runs.filter((run) => run.status === "running");
  const earlier = runs.filter((run) => run.status !== "running");
  const now = useNow(working.length ? 1000 : 30_000);
  // A desktop has this list as Runs.
  if (!usePhone()) return <Navigate to="/runs" search={{ factory }} replace />;
  return (
    <section className="phone-tab-page">
      <header className="phone-large">
        <h1 className="phone-large-title">Activity</h1>
      </header>
      {factories.length > 1 && (
        <nav className="phone-chips" aria-label="Filter by factory">
          {[undefined, ...factories.map(({ slug }) => slug)].map((slug) => (
            <Link
              key={slug ?? "all"}
              to="/home/activity"
              search={slug ? { factory: slug } : {}}
              replace
              className="phone-filter-chip"
              data-selected={slug === factory || undefined}
              aria-current={slug === factory ? "true" : undefined}
            >
              {slug ? `#${slug}` : "All"}
            </Link>
          ))}
        </nav>
      )}
      {factory && (
        <Link
          to="/f/$slug/activity"
          params={{ slug: factory }}
          className="phone-list-row"
        >
          <Icon name="chart" className="phone-hash" />
          <span className="phone-list-text">
            <span className="phone-list-title">Work Items and outcomes</span>
            <span className="phone-list-note">Everything in #{factory}</span>
          </span>
          <Icon name="chevron-down" className="phone-item-chevron" />
        </Link>
      )}
      {!data && (
        <p role="status" className="phone-list-empty">
          {error ? error.message : "Loading activity…"}
        </p>
      )}
      {data && runs.length === 0 && (
        <p className="phone-list-empty">No agent has run here yet.</p>
      )}
      {working.length > 0 && (
        <>
          <h2 className="phone-list-heading">Working now</h2>
          <RunRows label="Working now" runs={working} now={now} />
        </>
      )}
      {earlier.length > 0 && (
        <>
          <h2 className="phone-list-heading">Earlier</h2>
          <RunRows
            label="Earlier"
            runs={earlier}
            now={now}
            note={(run) => (
              <>
                , {ENDED[run.status]} {relativeTime(run.startedAt, now)}
              </>
            )}
          />
        </>
      )}
      {data && (
        <Link to="/runs" search={{ factory }} className="phone-list-more">
          Open Runs
        </Link>
      )}
    </section>
  );
}
