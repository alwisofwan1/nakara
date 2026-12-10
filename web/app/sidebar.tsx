import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { AgentType } from "../../src/web/api.ts";
import { inboxQuery, runsQuery, statusQuery } from "../lib/api";
import { backupStale, relativeTime } from "../lib/format";
import { Icon } from "../ui/icons";
import { useFactories } from "./factory";

/** An agent's avatar colour, keyed by its type (DESIGN.md: never stored). */
const AGENT_TILE: Record<AgentType, string> = {
  FOREMAN: "bg-agent-foreman",
  TRIAGE: "bg-agent-triage",
  SPEC: "bg-agent-spec",
  IMPLEMENT: "bg-agent-implement",
  REVIEW: "bg-agent-review",
  VERIFY: "bg-agent-verify",
  CUSTOM: "bg-agent-custom",
  REFLECT: "bg-agent-custom",
  SCORE: "bg-agent-custom",
};

/**
 * A factory's pages, shown under the open factory only until its channel
 * header carries them as tabs (#108).
 */
const FACTORY_PAGES = [
  ["/f/$slug/activity", "Activity"],
  ["/f/$slug/blueprint", "Blueprint"],
  ["/f/$slug/agents", "Agents"],
  ["/f/$slug/automations", "Automations"],
  ["/f/$slug/definition", "Definition"],
  ["/f/$slug/settings", "Settings"],
] as const;

/** What waits for the Operator in each factory, as the Inbox counts it. */
function useWaiting(): Map<string, number> {
  const { data } = useQuery(inboxQuery());
  const waiting = new Map<string, number>();
  if (!data) return waiting;
  for (const { factory } of [
    ...data.entries,
    ...data.reach,
    ...data.budget,
    ...data.lessons,
    ...data.logins,
  ])
    waiting.set(factory, (waiting.get(factory) ?? 0) + 1);
  return waiting;
}

function FactoryRow({
  slug,
  name,
  paused,
  broken,
  waiting,
  current,
  onNavigate,
}: {
  slug: string;
  name: string;
  paused: boolean;
  broken: boolean;
  waiting: number;
  current: boolean;
  onNavigate?: (() => void) | undefined;
}) {
  const noteId = useId();
  const notes = [
    paused && "Paused",
    broken && "No valid definition is loaded",
    waiting > 0 && `${waiting} waiting`,
  ].filter(Boolean);
  return (
    <li>
      <Link
        className="sidebar-row"
        to="/f/$slug/activity"
        params={{ slug }}
        title={name}
        data-current={current || undefined}
        data-waiting={waiting > 0 || undefined}
        aria-current={current ? "true" : undefined}
        aria-describedby={notes.length ? noteId : undefined}
        onClick={onNavigate}
      >
        <Icon name="hash" className="size-icon-sm shrink-0 opacity-70" />
        <span className="min-w-0 flex-1 truncate">{slug}</span>
        {paused && <Icon name="pause" className="size-icon-sm shrink-0" />}
        {broken && (
          <Icon name="circle-x" className="size-icon-sm shrink-0 text-bad" />
        )}
        {waiting > 0 && (
          <span className="sidebar-badge" aria-hidden="true">
            {waiting}
          </span>
        )}
        {notes.length > 0 && (
          <span id={noteId} hidden>
            {notes.join(", ")}
          </span>
        )}
      </Link>
      {current && (
        // biome-ignore lint/a11y/useSemanticElements: A fieldset groups form controls; this groups one factory's page links.
        <div className="factory-pages" role="group" aria-label={name}>
          {FACTORY_PAGES.map(([to, label]) => (
            <Link
              key={to}
              className="sidebar-subrow"
              to={to}
              params={{ slug }}
              activeProps={{ "aria-current": "page" }}
              onClick={onNavigate}
            >
              {label}
            </Link>
          ))}
        </div>
      )}
    </li>
  );
}

function AgentsAtWork({ onNavigate }: { onNavigate?: () => void }) {
  const { data } = useQuery(runsQuery({ status: "running" }));
  const runs = data?.runs ?? [];
  return (
    // Not a labelled region: its name would match the Runs page's Agent filter.
    <section className="sidebar-section">
      <h2 className="sidebar-heading">
        <Icon name="bot" className="size-icon shrink-0" />
        Agents at work
      </h2>
      {data && runs.length === 0 && (
        <p className="sidebar-empty">No agent is running</p>
      )}
      <ul>
        {runs.map((run) => (
          <li key={run.id}>
            <Link
              className="sidebar-row"
              to="/items/$itemId"
              params={{ itemId: String(run.itemId) }}
              title={`${run.agent} on #${run.itemId} ${run.itemTitle}`}
              onClick={onNavigate}
            >
              <span
                className={`agent-avatar ${AGENT_TILE[run.agentType]}`}
                aria-hidden="true"
              >
                {run.agent[0]?.toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {run.agent} <span className="text-faint">· #{run.itemId}</span>
              </span>
              <span className="live-dot" aria-hidden="true" />
              <span className="sr-only">running</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One footer line, led by a dot in its state's colour. */
function StatusLine({
  tone,
  children,
}: {
  tone: "ok" | "bad" | "idle";
  children: React.ReactNode;
}) {
  return (
    <div className="status-line">
      <span className={`status-dot status-dot-${tone}`} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

function StatusFooter() {
  const { data, isError } = useQuery(statusQuery);
  if (!data)
    return (
      <footer className="sidebar-footer">
        <p role="status">
          {isError ? "Status unavailable. Reconnecting…" : "Loading status…"}
        </p>
      </footer>
    );
  const stale = backupStale(data.backup);
  return (
    <footer className="sidebar-footer">
      <StatusLine
        tone={!data.github ? "idle" : data.github.error ? "bad" : "ok"}
      >
        GitHub poll ·{" "}
        {data.github ? (
          <>
            <time dateTime={data.github.at} title={data.github.at}>
              {new Date(data.github.at).toLocaleTimeString()}
            </time>
            {data.github.error ? " · Failed" : ""}
          </>
        ) : (
          "Not yet polled"
        )}
      </StatusLine>
      <StatusLine tone={data.telegram.configured ? "ok" : "idle"}>
        Telegram · {data.telegram.configured ? "Configured" : "Not configured"}
      </StatusLine>
      <StatusLine tone="idle">
        Slots · {data.slots.busy}/{data.slots.total} busy
      </StatusLine>
      <StatusLine tone={!data.backup.at || stale ? "bad" : "ok"}>
        Backup ·{" "}
        {data.backup.at ? (
          <>
            <time dateTime={data.backup.at} title={data.backup.at}>
              {relativeTime(data.backup.at)}
            </time>
            {stale ? " · Stale" : ""}
          </>
        ) : (
          "None yet"
        )}
      </StatusLine>
    </footer>
  );
}

/**
 * The channel list: factories like channels, the runs going on now and the
 * instance's status. `current` is the open factory, if any.
 */
export function Sidebar({
  current,
  onNewWork,
  onNavigate,
}: {
  current: string | undefined;
  onNewWork: () => void;
  onNavigate?: () => void;
}) {
  const { data } = useQuery(statusQuery);
  const factories = useFactories();
  const waiting = useWaiting();
  const headingId = useId();
  return (
    <>
      <div className="sidebar-head">
        {/* The command palette (#107) opens from here. */}
        <p className="workspace-name">
          Nakara
          <Icon name="chevron-down" className="size-icon-sm" />
        </p>
        <Link
          className="sidebar-icon"
          to="/setup"
          aria-label="Setup"
          title="Setup"
          onClick={onNavigate}
        >
          <Icon name="wrench" className="size-icon-sm" />
        </Link>
        <button
          type="button"
          className="sidebar-icon"
          aria-label="New work"
          title="New work"
          onClick={onNewWork}
        >
          <Icon name="plus" className="size-icon-sm" />
        </button>
      </div>
      <nav className="sidebar-section" aria-labelledby={headingId}>
        <div className="sidebar-heading">
          <Icon name="hash" className="size-icon shrink-0" />
          <h2 id={headingId} className="flex-1">
            Factories
          </h2>
          <Link
            className="sidebar-icon reveal"
            to="/factories/new"
            aria-label="New factory"
            title="New factory"
            onClick={onNavigate}
          >
            <Icon name="plus" className="size-icon-sm" />
          </Link>
        </div>
        <ul>
          {factories.map(({ slug, name, paused }) => {
            const problems = data?.factories.find((f) => f.slug === slug);
            return (
              <FactoryRow
                key={slug}
                slug={slug}
                name={name}
                paused={paused}
                broken={Boolean(problems && !problems.loaded)}
                waiting={waiting.get(slug) ?? 0}
                current={slug === current}
                onNavigate={onNavigate}
              />
            );
          })}
          <li>
            <Link
              className="sidebar-row sidebar-add"
              to="/factories/new"
              onClick={onNavigate}
            >
              <Icon name="plus" className="size-icon-sm shrink-0" />
              Add a factory
            </Link>
          </li>
        </ul>
      </nav>
      <AgentsAtWork onNavigate={onNavigate} />
      <nav aria-label="Workspace" className="mt-auto">
        <Link
          className="sidebar-row"
          to="/settings"
          activeProps={{ "aria-current": "page" }}
          onClick={onNavigate}
        >
          Settings
        </Link>
      </nav>
      <StatusFooter />
    </>
  );
}
