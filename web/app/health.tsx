import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { pollGithub, setupQuery, statusQuery } from "../lib/api";
import { backupStale, plural, relativeTime } from "../lib/format";
import { Icon } from "../ui/icons";
import { healthSummary, type Tone } from "./health-summary";
import { useLiveState } from "./live-events";
import { healthInThread } from "./phone-layout";

type Status = NonNullable<ReturnType<typeof useStatus>>;
type GithubPoll = Status["github"];
type Bucket = { limit: number; remaining: number };
type Quotas = { core?: Bucket; graphql?: Bucket };
type Quota = (Quotas & { app?: Quotas }) | null;

const useStatus = () => useQuery(statusQuery).data;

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

/** One line of the panel, led by a dot in its state's colour. */
function StatusLine({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <li className="status-line">
      <span className={`status-dot status-dot-${tone}`} aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

/**
 * The last GitHub poll. A failed one shows its error and a Retry (#178):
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
  return (
    <>
      <StatusLine tone={github?.error ? "bad" : github ? "ok" : "idle"}>
        <span title={quotaText(quota)}>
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
        </span>
      </StatusLine>
      {github?.error && (
        <li className="status-details-body">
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
        </li>
      )}
    </>
  );
}

/** The Connectors across factories (#243): all healthy, or the first failing one, linking to the Hub. */
function ConnectorsLine({
  summary,
  onOpen,
}: {
  summary: NonNullable<Status["connectors"]>;
  onOpen: () => void;
}) {
  const first = summary.failing[0];
  const more = summary.failing.length - 1;
  return (
    <StatusLine tone={first ? "bad" : summary.untested ? "idle" : "ok"}>
      <Link to="/home/connectors" onClick={onOpen} className="health-link">
        Connectors ·{" "}
        {first
          ? `${first.title} failing in ${first.factory}${more > 0 ? ` and ${more} more` : ""}`
          : summary.untested
            ? `${summary.ok} healthy, ${summary.untested} untested`
            : `All ${summary.total} healthy`}
      </Link>
    </StatusLine>
  );
}

/** The instance's health: its state in a few words, and what it is made of. */
export function useHealth() {
  const { data, isError } = useQuery(statusQuery);
  const live = useLiveState();
  // The Setup page's checks run Docker on the server, so the shell asks once
  // per load and then at most every five minutes; the Setup page itself
  // always checks afresh.
  const setup = useQuery({
    ...setupQuery,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  }).data;
  const failing = setup?.counts.fail ?? 0;
  const summary = data
    ? healthSummary({
        githubError: Boolean(data.github?.error),
        live,
        backup: { at: data.backup.at, stale: backupStale(data.backup) },
        failingChecks: failing,
      })
    : {
        tone: (isError ? "bad" : "idle") as Tone,
        label: isError ? "Status unavailable" : "Loading status…",
      };
  return { data, isError, live, failing, summary };
}

/** Every line of the instance's health. */
export function HealthLines({
  health: { data, isError, live },
  onOpen,
}: {
  health: ReturnType<typeof useHealth>;
  /** A line's link was followed. */
  onOpen: () => void;
}) {
  if (!data)
    return (
      <p role="status">
        {isError ? "Status unavailable. Reconnecting…" : "Loading status…"}
      </p>
    );
  const stale = backupStale(data.backup);
  return (
    <ul className="grid gap-2">
      <GithubLine github={data.github} quota={data.githubQuota} />
      <StatusLine
        tone={live === "live" ? "ok" : live === "lost" ? "bad" : "idle"}
      >
        Live ·{" "}
        {live === "live"
          ? "Connected"
          : live === "lost"
            ? "Reconnecting, polling meanwhile"
            : "Connecting"}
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
      {data.connectors && (
        <ConnectorsLine summary={data.connectors} onOpen={onOpen} />
      )}
      {data.mcp && (
        <StatusLine tone="idle">
          MCP · {plural(data.mcp.tokens, "token")}
          {data.mcp.lastCallAt ? (
            <>
              , last call{" "}
              <time dateTime={data.mcp.lastCallAt} title={data.mcp.lastCallAt}>
                {relativeTime(data.mcp.lastCallAt)}
              </time>
            </>
          ) : (
            ", no call yet"
          )}
        </StatusLine>
      )}
    </ul>
  );
}

/** What fails of the Setup checks, in words. */
export const failingChecks = (failing: number) =>
  `${failing} ${failing === 1 ? "check fails" : "checks fail"}`;

/**
 * The instance's health in the top bar: one pill that names the first
 * problem, and opens to every line (GitHub, live updates, Telegram, slots,
 * backup) and the Setup checks. A phone's thread shows it only while something
 * is wrong; elsewhere it is behind the avatar on Home.
 */
export function Health({
  place = "bar",
}: {
  /** The top bar, or the header of a phone's thread. */
  place?: "bar" | "thread";
}) {
  const health = useHealth();
  const { failing, summary } = health;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  // An open panel stays until it is closed, also once the problem has gone.
  if (place === "thread" && !healthInThread(summary.tone) && !open) return null;
  return (
    <div className="health" data-place={place} ref={root}>
      <button
        ref={button}
        type="button"
        className="health-pill"
        aria-label={`System status: ${summary.label}`}
        aria-expanded={open}
        aria-controls={panelId}
        data-tone={summary.tone}
        onClick={() => setOpen((v) => !v)}
      >
        {place === "thread" ? (
          <span className="phone-alert" aria-hidden="true">
            <Icon name="circle-alert" className="size-icon-rail" />
          </span>
        ) : (
          <span
            className={`status-dot status-dot-${summary.tone}`}
            aria-hidden="true"
          />
        )}
        <span className="health-label">{summary.label}</span>
      </button>
      <section
        id={panelId}
        className="health-panel"
        aria-label="System status"
        hidden={!open}
      >
        <HealthLines health={health} onOpen={() => setOpen(false)} />
        <Link
          className="health-setup"
          to="/setup"
          onClick={() => setOpen(false)}
        >
          <Icon name="wrench" className="size-icon-sm shrink-0" />
          <span className="flex-1">Setup</span>
          {failing > 0 && (
            <span className="text-bad">{failingChecks(failing)}</span>
          )}
        </Link>
      </section>
    </div>
  );
}
