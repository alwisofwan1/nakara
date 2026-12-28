import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { RunRowDto, RunStatus } from "../../src/web/api.ts";
import { type RunFilter, runsQuery } from "../lib/api";
import {
  FactoryAvatar,
  FactoryFilter,
  factorySearch,
  useFactories,
} from "../app/factory";
import { AGENT_TILE } from "../app/sidebar";
import { formatDuration, relativeTime, runDuration } from "../lib/format";
import { Icon, type IconName } from "../ui/icons";

const STATUSES = [
  ["running", "Running"],
  ["queued", "Queued"],
  ["failed", "Failed"],
  ["succeeded", "Succeeded"],
  ["cancelled", "Cancelled"],
  ["interrupted", "Interrupted"],
] as const satisfies readonly (readonly [RunStatus, string])[];

export const Route = createFileRoute("/runs/")({
  validateSearch: (search: Record<string, unknown>): RunFilter => ({
    status: STATUSES.find(([status]) => status === search.status)?.[0],
    agent:
      typeof search.agent === "string" && search.agent
        ? search.agent
        : undefined,
    factory: factorySearch(search.factory),
  }),
  loaderDeps: ({ search: { status, agent, factory } }) => ({
    status,
    agent,
    factory,
  }),
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(runsQuery(deps));
  },
  staticData: { title: "Runs" },
  component: Runs,
});

/** The status column: one glyph and tone per status, its word for readers. */
const STATUS_LOOK: Record<RunStatus, { icon: IconName | null; tone: string }> =
  {
    running: { icon: null, tone: "text-live" },
    queued: { icon: "clock", tone: "text-muted" },
    failed: { icon: "circle-x", tone: "text-bad" },
    succeeded: { icon: "circle-check", tone: "text-ok" },
    cancelled: { icon: "ban", tone: "text-muted" },
    interrupted: { icon: "circle-stop", tone: "text-muted" },
  };

function StatusIcon({ status }: { status: RunStatus }) {
  const look = STATUS_LOOK[status];
  const label = STATUSES.find(([s]) => s === status)?.[1] ?? status;
  return (
    <span className={`run-status ${look.tone}`} title={label}>
      {look.icon ? (
        <Icon name={look.icon} className="size-icon" />
      ) : (
        <span className="live-dot" aria-hidden="true" />
      )}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** A display clock; data itself refreshes only through /api/events. */
function useNow(interval: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}

function RunRow({
  run,
  now,
  factory,
}: {
  run: RunRowDto;
  now: number;
  factory: { name: string; avatarColor: string } | undefined;
}) {
  const duration = runDuration(run, now);
  return (
    <li className="run-row">
      <StatusIcon status={run.status} />
      <span className="run-cell-agent">
        <span
          className={`agent-avatar ${AGENT_TILE[run.agentType] ?? AGENT_TILE.CUSTOM}`}
          aria-hidden="true"
        >
          {run.agent[0]?.toUpperCase()}
        </span>
        {/* The row's link: it covers the row, so the whole row opens the run. */}
        <Link
          className="run-row-link"
          to="/runs/$runId"
          params={{ runId: String(run.id) }}
        >
          {run.agent}{" "}
          <span className="font-normal text-muted">run #{run.id}</span>
        </Link>
      </span>
      <span className="run-cell-title">
        {run.itemId !== null ? (
          <Link
            className="run-item-link"
            to="/items/$itemId"
            params={{ itemId: String(run.itemId) }}
          >
            <span className="run-item-id">#{run.itemId}</span> {run.itemTitle}
          </Link>
        ) : (
          // A Conversation has no page of its own yet (#143); the row opens the turn.
          <span className="run-item-link">
            <span className="run-item-id">Conversation</span>{" "}
            {run.conversation?.title}
          </span>
        )}
      </span>
      <span className="run-cell-factory">
        {factory ? (
          <>
            <FactoryAvatar name={factory.name} color={factory.avatarColor} />
            <span className="truncate">{factory.name}</span>
          </>
        ) : (
          <span className="truncate">{run.factory}</span>
        )}
      </span>
      <span className="run-cell-started">
        <span className="sr-only">Started </span>
        <time dateTime={run.startedAt} title={run.startedAt}>
          {relativeTime(run.startedAt, now)}
        </time>
      </span>
      <span className="run-cell-duration">
        <span className="sr-only">Duration </span>
        {duration === null ? (
          "—"
        ) : (
          <time dateTime={`PT${Math.floor(duration / 1000)}S`}>
            {formatDuration(duration)}
          </time>
        )}
      </span>
      <Icon name="chevron-down" className="run-chevron" />
    </li>
  );
}

function Runs() {
  const filter = Route.useSearch();
  const navigate = Route.useNavigate();
  const factories = useFactories();
  const { data, isError, isPending } = useQuery({
    ...runsQuery(filter),
    placeholderData: keepPreviousData,
  });
  const running = data?.runs.some((run) => run.status === "running");
  const now = useNow(running ? 1000 : 30_000);
  const agents = data?.agents ?? [];
  const agentOptions =
    filter.agent && !agents.includes(filter.agent)
      ? [filter.agent, ...agents]
      : agents;
  return (
    <section className="page">
      <div className="page-in">
        <div className="page-head">
          <div className="min-w-0">
            <h1 className="page-name text-page-title">Runs</h1>
            <p className="page-description">
              Every Foreman Turn and Agent Run across your factories. Open one
              for its log.
            </p>
          </div>
        </div>
        <div className="runs-filters">
          <nav className="flex flex-wrap gap-1.5" aria-label="Filter by status">
            <Link
              className="filter-pill"
              search={(prev) => ({ ...prev, status: undefined })}
              to="/runs"
              aria-current={!filter.status ? "true" : undefined}
              data-selected={!filter.status || undefined}
            >
              All
            </Link>
            {STATUSES.map(([status, label]) => (
              <Link
                key={status}
                className="filter-pill"
                search={(prev) => ({ ...prev, status })}
                to="/runs"
                aria-current={filter.status === status ? "true" : undefined}
                data-selected={filter.status === status || undefined}
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-meta text-muted">
              Agent
              <select
                className="rounded-control border border-line bg-bg px-2 py-1 text-meta text-text max-drawer:text-phone-message"
                value={filter.agent ?? ""}
                onChange={(event) =>
                  navigate({
                    search: (prev) => ({
                      ...prev,
                      agent: event.target.value || undefined,
                    }),
                  })
                }
              >
                <option value="">All agents</option>
                {agentOptions.map((agent) => (
                  <option key={agent} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
            </label>
            <FactoryFilter
              value={filter.factory}
              onChange={(factory) =>
                navigate({ search: (prev) => ({ ...prev, factory }) })
              }
            />
          </div>
        </div>
        {data ? (
          data.runs.length ? (
            <div className="runs-list">
              <div className="run-row run-head" aria-hidden="true">
                <span className="run-status" />
                <span className="run-cell-agent">Agent</span>
                <span className="run-cell-title">Work Item</span>
                <span className="run-cell-factory">Factory</span>
                <span className="run-cell-started">Started</span>
                <span className="run-cell-duration">Duration</span>
                <span className="run-chevron" />
              </div>
              <ul aria-label="Runs">
                {data.runs.map((run) => (
                  <RunRow
                    key={run.id}
                    run={run}
                    now={now}
                    factory={factories?.find((f) => f.slug === run.factory)}
                  />
                ))}
              </ul>
              {data.truncated && (
                <p className="run-list-note">
                  Showing the latest {data.runs.length} runs.
                </p>
              )}
            </div>
          ) : (
            <p className="text-muted">
              {filter.status || filter.agent || filter.factory ? (
                <>
                  No runs match these filters.{" "}
                  <Link className="text-accent hover:underline" to="/runs">
                    Clear filters
                  </Link>
                </>
              ) : (
                "No runs yet."
              )}
            </p>
          )
        ) : (
          <p className="text-muted" role="status">
            {isError && !isPending ? "Unable to load runs." : "Loading runs…"}
          </p>
        )}
      </div>
    </section>
  );
}
