import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveState } from "./live-events";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { AgentType } from "../../src/web/api.ts";
import {
  inboxQuery,
  pollGithub,
  runsQuery,
  statusQuery,
  unreadQuery,
} from "../lib/api";
import { backupStale, relativeTime } from "../lib/format";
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

/** Whether live updates arrive (#167); while lost, pages refetch by polling. */
function LiveLine() {
  const state = useLiveState();
  return (
    <StatusLine
      tone={state === "live" ? "ok" : state === "lost" ? "bad" : "idle"}
    >
      Live ·{" "}
      {state === "live"
        ? "Connected"
        : state === "lost"
          ? "Reconnecting, polling meanwhile"
          : "Connecting"}
    </StatusLine>
  );
}

type GithubPoll = { at: string; error: string | null } | null;
type Bucket = { limit: number; remaining: number };
type Quotas = { core?: Bucket; graphql?: Bucket };
type Quota = (Quotas & { app?: Quotas }) | null;

const left = (name: string, q: Quotas) =>
  q.core && q.graphql
    ? `${name} core ${q.core.remaining.toLocaleString()}/${q.core.limit.toLocaleString()}, GraphQL ${q.graphql.remaining.toLocaleString()}/${q.graphql.limit.toLocaleString()}`
    : null;

/** The API quotas left, as a short line (#178, #187). */
const quotaText = (quota: Quota) => {
  if (!quota) return undefined;
  const parts = [
    left("Your login:", quota),
    quota.app ? left("GitHub App:", quota.app) : null,
  ].filter(Boolean);
  return parts.length ? `API quota left. ${parts.join(". ")}` : undefined;
};

/**
 * The last GitHub poll. A failed one opens to its error and a Retry (#178):
 * a red dot alone does not say what broke or what to do.
 */
function GithubLine({ github, quota }: { github: GithubPoll; quota: Quota }) {
  const client = useQueryClient();
  const retry = useMutation({
    mutationFn: pollGithub,
    onSuccess: ({ github: poll }) =>
      client.setQueryData(
        statusQuery.queryKey,
        (current) => current && { ...current, github: poll },
      ),
  });
  const line = (
    <>
      GitHub poll ·{" "}
      {github ? (
        <>
          <time dateTime={github.at} title={github.at}>
            {new Date(github.at).toLocaleTimeString()}
          </time>
          {github.error ? " · Failed" : ""}
        </>
      ) : (
        "Not yet polled"
      )}
    </>
  );
  if (!github?.error)
    return (
      <div title={quotaText(quota)}>
        <StatusLine tone={github ? "ok" : "idle"}>{line}</StatusLine>
      </div>
    );
  return (
    <details className="status-details">
      <summary className="status-line">
        <span className="status-dot status-dot-bad" aria-hidden="true" />
        <span>{line}</span>
      </summary>
      <div className="status-details-body">
        <pre className="status-error">{github.error}</pre>
        {quota && <p>{quotaText(quota)}</p>}
        <button
          type="button"
          className="ghost"
          disabled={retry.isPending}
          onClick={() => retry.mutate()}
        >
          {retry.isPending ? "Polling GitHub…" : "Retry"}
        </button>
        {retry.isError && <p role="alert">{retry.error.message}</p>}
      </div>
    </details>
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
      <GithubLine github={data.github} quota={data.githubQuota} />
      <LiveLine />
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
      <button type="button" className="sidebar-find" onClick={openPalette}>
        <Icon name="search" className="size-icon-sm shrink-0" />
        Find a factory or Work Item…
      </button>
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
      <StatusFooter />
    </>
  );
}
