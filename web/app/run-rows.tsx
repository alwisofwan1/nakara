import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { RunRowDto } from "../../src/web/api.ts";
import { formatDuration, runDuration } from "../lib/format";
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
                <span className="phone-list-title">
                  {run.itemId !== null
                    ? run.itemTitle
                    : (run.conversation?.title ?? "Conversation")}
                </span>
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
