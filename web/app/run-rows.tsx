import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { RunRowDto, RunStatus } from "../../src/web/api.ts";
import type { Ended } from "../features/activity/recent";
import { formatDuration, runDuration, timeOfDay } from "../lib/format";
import { Icon } from "../ui/icons";
import { AGENT_TILE } from "./sidebar";

/** What a run works on, and the page a phone shows it on. */
const target = (run: RunRowDto) =>
  run.itemId !== null
    ? ({
        to: "/f/$slug/threads",
        params: { slug: run.factory },
        search: { item: run.itemId },
      } as const)
    : ({ to: "/runs/$runId", params: { runId: String(run.id) } } as const);

const titleOf = (run: RunRowDto) =>
  run.itemId !== null
    ? run.itemTitle
    : (run.conversation?.title ?? "Conversation");

/** Runs as a phone's rows: the agent, what it works on, and for how long. */
export function RunRows({
  label,
  runs,
  now,
  note,
}: {
  label: string;
  runs: readonly RunRowDto[];
  now: number;
  /** Said after the model: what became of the run. */
  note?: (run: RunRowDto) => ReactNode;
}) {
  return (
    <ul aria-label={label}>
      {runs.map((run) => {
        const duration = runDuration(run, now);
        return (
          <li key={run.id}>
            <Link {...target(run)} className="phone-list-row">
              <span
                className={`phone-agent ${AGENT_TILE[run.agentType]}`}
                data-live={run.status === "running" || undefined}
                aria-hidden="true"
              >
                {run.agent[0]?.toUpperCase()}
              </span>
              <span className="phone-list-text">
                <span className="phone-list-title">{titleOf(run)}</span>
                <span className="phone-list-note">
                  {run.agent}
                  {run.itemId !== null && ` on #${run.itemId}`}
                  {run.model && `, ${run.model}`}
                  {note?.(run)}
                </span>
              </span>
              {duration !== null && (
                <span className="phone-list-value">
                  {formatDuration(duration)}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const OUTCOME: Record<RunStatus, string> = {
  running: "running",
  queued: "queued",
  succeeded: "done",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
};

/** What ended, as a phone's rows: a run by its agent, a closed Work Item by a check. */
export function EndedRows({
  label,
  ended,
}: {
  label: string;
  ended: readonly Ended[];
}) {
  return (
    <ul aria-label={label}>
      {ended.map((entry) => (
        <li key={entry.key}>
          {entry.kind === "run" ? (
            <EndedRun run={entry.run} at={entry.at} />
          ) : (
            <Link
              to="/f/$slug/threads"
              params={{ slug: entry.factory }}
              search={{ item: entry.item.id }}
              className="phone-list-row"
            >
              <span
                className="phone-ended"
                data-tone={entry.item.stage === "complete" ? "ok" : undefined}
                aria-hidden="true"
              >
                <Icon
                  name={entry.item.stage === "complete" ? "check" : "ban"}
                  className="size-avatar"
                />
              </span>
              <span className="phone-list-text">
                <span className="phone-list-title">{entry.item.title}</span>
                <span className="phone-list-note">
                  Work Item #{entry.item.id}{" "}
                  {entry.item.stage === "complete" ? "complete" : "cancelled"}
                </span>
              </span>
              <EndedAt at={entry.at} />
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

const EndedAt = ({ at }: { at: string }) => (
  <time className="phone-list-value" dateTime={at}>
    {timeOfDay(at)}
  </time>
);

function EndedRun({ run, at }: { run: RunRowDto; at: string }) {
  const bad = run.status === "failed" || run.status === "interrupted";
  return (
    <Link {...target(run)} className="phone-list-row">
      <span
        className={`phone-agent ${AGENT_TILE[run.agentType]}`}
        aria-hidden="true"
      >
        {run.agent[0]?.toUpperCase()}
      </span>
      <span className="phone-list-text">
        <span className="phone-list-title">{titleOf(run)}</span>
        <span className="phone-list-note" data-tone={bad ? "bad" : undefined}>
          {run.agent}
          {run.itemId !== null && ` on #${run.itemId}`}, {OUTCOME[run.status]}
          {run.durationMs !== null &&
            `${run.status === "succeeded" ? " in" : " after"} ${formatDuration(run.durationMs)}`}
        </span>
      </span>
      <EndedAt at={at} />
    </Link>
  );
}
