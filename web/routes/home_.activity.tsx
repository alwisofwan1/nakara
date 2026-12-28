import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { factorySearch, useFactories } from "../app/factory";
import { usePhone } from "../app/phone";
import { EndedRows, RunRows } from "../app/run-rows";
import {
  isWorking,
  mayMissRuns,
  recentDays,
} from "../features/activity/recent";
import { useNow } from "../features/item/item-cards";
import { activityQuery, runsQuery } from "../lib/api";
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

function Activity() {
  const { factory } = Route.useSearch();
  const factories = useFactories();
  const { data, error } = useQuery({
    ...runsQuery({ factory }),
    placeholderData: keepPreviousData,
  });
  const phone = usePhone();
  const shown = factories.filter((f) => !factory || f.slug === factory);
  const items = useQueries({
    queries: shown.map(({ slug }) => ({
      ...activityQuery(slug),
      enabled: phone,
    })),
  });
  const runs = data?.runs ?? [];
  const working = runs.filter(isWorking);
  const now = useNow(working.length ? 1000 : 30_000);
  const days = recentDays(
    runs,
    shown.map(({ slug }, index) => ({
      factory: slug,
      items: items[index]?.data?.items ?? [],
    })),
    now,
  );
  const missing = shown.filter((_, index) => items[index]?.isError);
  const loading = !data || items.some((query) => query.isPending);
  // A desktop has this list as Runs.
  if (!phone) return <Navigate to="/runs" search={{ factory }} replace />;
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
      {error && (
        <p role="alert" className="phone-list-empty text-bad">
          {error.message}
        </p>
      )}
      {missing.length > 0 && (
        <p role="alert" className="phone-list-empty text-bad">
          Unable to load the Work Items of{" "}
          {missing.map(({ slug }) => `#${slug}`).join(", ")}
        </p>
      )}
      {working.length > 0 && (
        <>
          <h2 className="phone-list-heading">Working now</h2>
          <RunRows
            label="Working now"
            runs={working}
            now={now}
            note={(run) => run.status === "queued" && ", waits for a free slot"}
          />
        </>
      )}
      {days.map(({ label, ended }) => (
        <section key={label} aria-label={label}>
          <h2 className="phone-list-heading">{label}</h2>
          <EndedRows label={`Ended ${label.toLowerCase()}`} ended={ended} />
        </section>
      ))}
      {loading && !error && (
        <p role="status" className="phone-list-empty">
          Loading activity…
        </p>
      )}
      {!loading && days.length === 0 && (
        <p className="phone-list-empty">Nothing ended today or yesterday.</p>
      )}
      {data && mayMissRuns(data, now) && (
        <p className="phone-list-empty">
          Only the latest {runs.length} runs are here.
        </p>
      )}
      {data && (
        <Link to="/runs" search={{ factory }} className="phone-list-more">
          Open Runs
        </Link>
      )}
    </section>
  );
}
