import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { AgentType } from "../../src/web/api.ts";
import { inboxQuery, runsQuery, statusQuery, unreadQuery } from "../lib/api";
import { Icon } from "../ui/icons";
import { useFactories } from "./factory";
import { useOpenPalette } from "./palette";

/** An agent's avatar colour, keyed by its type (DESIGN.md: never stored). */
export const AGENT_TILE: Record<AgentType, string> = {
  FOREMAN: "bg-agent-foreman",
  TRIAGE: "bg-agent-triage",
  SPEC: "bg-agent-spec",
  IMPLEMENT: "bg-agent-implement",
  REVIEW: "bg-agent-review",
  VERIFY: "bg-agent-verify",
  CUSTOM: "bg-agent-custom",
  REFLECT: "bg-agent-custom",
  SCORE: "bg-agent-custom",
  PICK: "bg-agent-review",
};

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
    ...data.connectors,
    ...data.rules,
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
  unread,
  current,
  onNavigate,
}: {
  slug: string;
  name: string;
  paused: boolean;
  broken: boolean;
  waiting: number;
  /** Its unread Conversations (#183): the name turns bold, as in Slack. */
  unread: number;
  current: boolean;
  onNavigate?: (() => void) | undefined;
}) {
  const noteId = useId();
  const notes = [
    paused && "Paused",
    broken && "No valid definition is loaded",
    waiting > 0 && `${waiting} waiting`,
    unread > 0 && `${unread} unread`,
  ].filter(Boolean);
  return (
    <li>
      <Link
        className="sidebar-row"
        to="/f/$slug/threads"
        params={{ slug }}
        title={name}
        data-current={current || undefined}
        data-waiting={waiting > 0 || undefined}
        data-unread={unread > 0 || undefined}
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
    </li>
  );
}

function AgentsAtWork({ onNavigate }: { onNavigate?: () => void }) {
  const { data } = useQuery(runsQuery({ status: "running" }));
  const runs = data?.runs ?? [];
  return (
    // Not a labelled region: its name would match the Runs page's Agent filter.
    <section className="sidebar-section">
      <h2 className="sidebar-heading">Agents at work</h2>
      {data && runs.length === 0 && (
        <p className="sidebar-empty">No agent is running</p>
      )}
      <ul>
        {runs.map((run) => (
          <li key={run.id}>
            <Link
              className="sidebar-row"
              {...(run.itemId !== null
                ? {
                    to: "/items/$itemId",
                    params: { itemId: String(run.itemId) },
                  }
                : { to: "/runs/$runId", params: { runId: String(run.id) } })}
              title={
                run.itemId !== null
                  ? `${run.agent} on #${run.itemId} ${run.itemTitle}`
                  : `${run.agent} in the Conversation ${run.conversation?.title ?? ""}`
              }
              onClick={onNavigate}
            >
              <span
                className={`agent-avatar ${AGENT_TILE[run.agentType]}`}
                aria-hidden="true"
              >
                {run.agent[0]?.toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {run.agent}{" "}
                <span className="text-faint">
                  ·{" "}
                  {run.itemId !== null
                    ? `#${run.itemId}`
                    : run.role === "title"
                      ? "Conversation title"
                      : "Conversation"}
                </span>
              </span>
              <span className="sidebar-presence">
                <span className="live-dot" aria-hidden="true" />
                working
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The channel list: factories like channels, the runs going on now and the
 * workspace pages. The instance's status is the top bar's health pill.
 * `current` is the open factory, if any.
 */
export function Sidebar({
  current,
  onNavigate,
}: {
  current: string | undefined;
  onNavigate?: () => void;
}) {
  const { data } = useQuery(statusQuery);
  const unread = useQuery(unreadQuery).data;
  const factories = useFactories();
  const waiting = useWaiting();
  const headingId = useId();
  const openPalette = useOpenPalette();
  return (
    <>
      <div className="sidebar-head">
        <button
          type="button"
          className="workspace-name"
          aria-label="Nakara: search or jump to"
          onClick={openPalette}
        >
          Nakara
          <Icon name="chevron-down" className="size-icon-sm" />
        </button>
      </div>
      <nav className="sidebar-section" aria-labelledby={headingId}>
        <div className="sidebar-heading">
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
                unread={unread?.factories[slug] ?? 0}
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
          to="/home/connectors"
          activeProps={{ "aria-current": "page" }}
          onClick={onNavigate}
        >
          Connectors
        </Link>
        <Link
          className="sidebar-row"
          to="/settings"
          activeProps={{ "aria-current": "page" }}
          onClick={onNavigate}
        >
          Settings
        </Link>
      </nav>
    </>
  );
}
