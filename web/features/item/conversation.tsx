import { MessageFiles } from "../threads/composer-files";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ConversationEntryDto } from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import { itemFileUrl, newWorkQuery } from "../../lib/api";
import {
  dayLabel,
  formatDuration,
  runDuration,
  timeOfDay,
} from "../../lib/format";
import { Icon, type IconName } from "../../ui/icons";
import { MarkdownText } from "../../ui/markdown";
import { LogView } from "../run/log-view";
import { AskCard } from "./ask-card";
import { useRunLog } from "../run/run-log";
import { foldedCount } from "./fold";
import { type Item, money, RUN_STATUS } from "./item-cards";

type Run = Extract<ConversationEntryDto, { kind: "run" }>;
type LiveRun = Omit<Run, "kind" | "at" | "report">;
type Row =
  | { key: string; at: string; kind: "created" }
  | { key: string; at: string; kind: "entry"; entry: ConversationEntryDto }
  | { key: string; at: string; kind: "live"; run: LiveRun };

const initials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || "?";

const STATUS_ICON: Partial<Record<Run["status"], IconName>> = {
  succeeded: "check",
  failed: "circle-x",
  cancelled: "ban",
  interrupted: "ban",
};

/**
 * A work item's conversation in time order, as a thread: day separators,
 * messages with their author's avatar, event lines, and each run as a card
 * inside its agent's message. Rows that arrive live rise in; the rest do not.
 * In the Threads panel (`fold`) a long thread keeps its newest rows open and
 * folds the rest behind "Show N earlier messages", and the ask card sits
 * over the composer instead (`ask` false).
 */
export function Conversation({
  item,
  now,
  fold = false,
  ask = true,
  phone = false,
}: {
  item: Item;
  now: number;
  fold?: boolean;
  ask?: boolean;
  /** A phone's thread: each run is one line until it opens. */
  phone?: boolean;
}) {
  const operator = useQuery({
    ...newWorkQuery(item.factory),
    enabled: Boolean(item.factory),
  }).data?.defaults.requester;
  const rows: Row[] = [
    { key: "created", at: item.details.createdAt, kind: "created" },
    ...item.conversation.map(
      (entry): Row => ({
        key: `${entry.kind}:${entry.id}`,
        at: entry.at,
        kind: "entry",
        entry,
      }),
    ),
  ];
  if (item.card.kind === "live")
    rows.push({
      key: `run:${item.card.run.id}`,
      at: item.card.run.startedAt,
      kind: "live",
      run: item.card.run,
    });
  // Stable: the request stays after its creation at the same instant.
  rows.sort((a, b) => a.at.localeCompare(b.at));

  // Rows on screen when the page opened stay still; later ones rise in.
  const seen = useRef<Set<string> | null>(null);
  const fresh = useRef(new Set<string>());
  if (seen.current)
    for (const row of rows)
      if (!seen.current.has(row.key)) fresh.current.add(row.key);
  useEffect(() => {
    seen.current ??= new Set();
    for (const row of rows) seen.current.add(row.key);
  });

  // Opening the fold keeps what is on screen where it is.
  const [opened, setOpened] = useState(false);
  const folded = fold ? foldedCount(rows.length, opened) : 0;
  const foldButton = useRef<HTMLButtonElement>(null);
  const fromFoot = useRef<{ el: Element; distance: number } | null>(null);
  const open = () => {
    const el = foldButton.current?.closest("[data-thread-scroll]");
    if (el) fromFoot.current = { el, distance: el.scrollHeight - el.scrollTop };
    setOpened(true);
  };
  useLayoutEffect(() => {
    const kept = fromFoot.current;
    if (!opened || !kept) return;
    kept.el.scrollTop = kept.el.scrollHeight - kept.distance;
    fromFoot.current = null;
  }, [opened]);

  const durations = new Map(item.runs.map((run) => [run.id, run]));
  let day = "";
  return (
    <div className="conversation">
      {folded > 0 && (
        <button
          ref={foldButton}
          type="button"
          className="conversation-fold"
          onClick={open}
        >
          <Icon name="chevron-up" className="size-icon-sm" />
          Show {folded} earlier {folded === 1 ? "message" : "messages"}
        </button>
      )}
      {rows.slice(folded).map((row) => {
        const label = dayLabel(row.at, now);
        const separator = label !== day;
        day = label;
        return (
          <div
            key={row.key}
            className={fresh.current.has(row.key) ? "rise-in" : undefined}
          >
            {separator && (
              <div className="day-separator">
                <span>{label}</span>
              </div>
            )}
            <RowView
              row={row}
              item={item}
              operator={operator}
              phone={phone}
              now={now}
              durationMs={
                row.kind === "entry" && row.entry.kind === "run"
                  ? (durations.get(row.entry.id)?.durationMs ?? null)
                  : null
              }
            />
          </div>
        );
      })}
      {ask && <AskCard item={item} />}
    </div>
  );
}

function RowView({
  row,
  item,
  operator,
  phone,
  now,
  durationMs,
}: {
  row: Row;
  item: Item;
  operator: string | undefined;
  phone: boolean;
  now: number;
  durationMs: number | null;
}) {
  if (row.kind === "created") {
    const { source, automation } = item.details;
    return (
      <EventLine icon="plus" at={row.at}>
        Created from {source}
        {automation ? ` by the ${automation} automation` : ""}
      </EventLine>
    );
  }
  if (row.kind === "live")
    return (
      <RunMessage
        run={{ ...row.run, at: row.at, report: null }}
        durationMs={null}
        now={now}
        phone={phone}
      />
    );
  const { entry } = row;
  switch (entry.kind) {
    case "message": {
      if (entry.author === "factory")
        return (
          <Message
            avatar={
              <span className={`message-avatar ${AGENT_TILE.FOREMAN}`}>F</span>
            }
            name="Foreman"
            author="foreman"
            at={entry.at}
          >
            {entry.routed ? (
              <RoutedCard routed={entry.routed} />
            ) : (
              <div className="message-text">
                <MarkdownText text={entry.body} />
              </div>
            )}
          </Message>
        );
      // The request is the requester's; later human messages are the Operator's.
      const you =
        entry.id !== 0 || entry.name === "You" || entry.name === operator;
      return (
        <Message
          avatar={
            you ? (
              <span className="message-avatar message-avatar-you">OP</span>
            ) : (
              <span className="message-avatar message-avatar-person">
                {initials(entry.name)}
              </span>
            )
          }
          name={you ? "You" : entry.name}
          author={you ? "operator" : "person"}
          tag={entry.via ? `via ${entry.via}` : null}
          at={entry.at}
        >
          {entry.id === 0 ? (
            <>
              <div className="message-text">
                <MarkdownText text={entry.body} />
              </div>
              <MessageFiles
                files={item.files}
                url={(file) => itemFileUrl(item.id, file)}
              />
            </>
          ) : (
            <div className="message-text">
              <MarkdownText text={entry.body} />
            </div>
          )}
        </Message>
      );
    }
    case "run":
      return (
        <RunMessage
          run={entry}
          durationMs={durationMs}
          now={now}
          phone={phone}
        />
      );
    case "approval": {
      const ref = entry.refLabel ? `Spec ${entry.refLabel}` : "the spec";
      const text =
        entry.approval === "question"
          ? `Answered${entry.answer ? `: “${entry.answer}”` : ""}`
          : entry.status === "approved"
            ? `Approved ${ref}`
            : `Requested changes to ${ref}`;
      return (
        <ResolvedLine at={entry.at}>
          {entry.refUrl ? (
            <a href={entry.refUrl} className="hover:underline">
              {text}
            </a>
          ) : (
            text
          )}
        </ResolvedLine>
      );
    }
    case "resolved":
      return (
        <ResolvedLine at={entry.at}>
          {entry.ask === "handoff" ? (
            <a href={entry.prUrl} className="hover:underline">
              Merged {entry.prLabel}
            </a>
          ) : entry.ask === "budget" ? (
            `Raised the budget to ${money(entry.limitUsd)}`
          ) : (
            `Raised the run limit to ${entry.maxRuns} runs`
          )}
        </ResolvedLine>
      );
  }
}

/** A settled ask: what was decided, and when. */
function ResolvedLine({ at, children }: { at: string; children: ReactNode }) {
  return (
    <p className="resolved-line">
      <Icon name="check" className="size-icon-sm shrink-0 text-ok" />
      <span className="min-w-0">{children}</span>
      <time className="message-time" dateTime={at} title={at}>
        {timeOfDay(at)}
      </time>
    </p>
  );
}

function Message({
  avatar,
  author,
  name,
  tag,
  at,
  children,
}: {
  avatar: ReactNode;
  author: "operator" | "person" | "foreman" | "agent";
  name: string;
  tag?: string | null;
  at: string;
  children: ReactNode;
}) {
  return (
    <article className="message" data-author={author}>
      <span aria-hidden="true">{avatar}</span>
      <div className="message-body">
        <p className="message-meta">
          <span className="message-name">{name}</span>
          {tag && <span className="message-tag">{tag}</span>}
          <time className="message-time" dateTime={at} title={at}>
            {timeOfDay(at)}
          </time>
        </p>
        {children}
      </div>
    </article>
  );
}

function EventLine({
  icon,
  at,
  children,
}: {
  icon: IconName;
  at: string;
  children: ReactNode;
}) {
  return (
    <p className="event-line">
      <span className="event-icon" aria-hidden="true">
        <Icon name={icon} className="size-icon-sm" />
      </span>
      <span className="min-w-0">{children}</span>
      <time className="message-time" dateTime={at} title={at}>
        {timeOfDay(at)}
      </time>
    </p>
  );
}

/** How long a run has been working: "40s", "4m", "1h 5m". */
export function workingFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * A run as its agent's message, in the agent's own voice: what its report
 * says, or that it is working, with the run as a card inside it.
 */
function RunMessage({
  run,
  durationMs,
  now,
  phone,
}: {
  run: Omit<Run, "kind">;
  durationMs: number | null;
  now: number;
  phone: boolean;
}) {
  return (
    <Message
      avatar={
        <span
          className={`message-avatar ${AGENT_TILE[run.agentType] ?? AGENT_TILE.CUSTOM}`}
        >
          {run.agent[0]?.toUpperCase()}
        </span>
      }
      name={run.agent}
      author="agent"
      tag={run.harness}
      at={run.startedAt}
    >
      {run.status === "running"
        ? // A phone's run line says it.
          !phone && (
            <p className="working-line">
              <span className="live-dot" aria-hidden="true" />
              {run.agent} is working ·{" "}
              {workingFor(now - Date.parse(run.startedAt))}
            </p>
          )
        : run.report && (
            <div className="message-text">
              <MarkdownText text={run.report} />
            </div>
          )}
      {phone ? (
        <RunLine run={run} durationMs={durationMs} now={now} />
      ) : (
        <RunCard run={run} durationMs={durationMs} now={now} />
      )}
    </Message>
  );
}

function RunCard({
  run,
  durationMs,
  now,
}: {
  run: Omit<Run, "kind" | "report">;
  durationMs: number | null;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const status = RUN_STATUS[run.status];
  const live = run.status === "running" || run.status === "queued";
  const elapsed = runDuration(
    { status: run.status, startedAt: run.startedAt, durationMs },
    now,
  );
  const icon = STATUS_ICON[run.status];
  return (
    <div className="run-card" data-status={run.status}>
      <button
        type="button"
        className="run-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span className="run-title">{run.title}</span>
        <span className={`run-status run-status-${status.tone}`}>
          {live ? (
            <span className="live-dot" aria-hidden="true" />
          ) : (
            icon && <Icon name={icon} className="size-icon-sm" />
          )}
          {status.label}
        </span>
        {elapsed !== null && (
          <span className="run-figure">{formatDuration(elapsed)}</span>
        )}
        <span className="run-figure">{money(run.costUsd)}</span>
        <Icon name="chevron-down" className="run-chevron size-icon" />
      </button>
      {run.summary && <p className="run-summary">{run.summary}</p>}
      {open && (
        <div id={id} className="run-open">
          <RunLog id={run.id} queued={run.status === "queued"} />
        </div>
      )}
      <Link
        to="/runs/$runId"
        params={{ runId: String(run.id) }}
        className="run-link"
      >
        View log →
      </Link>
    </div>
  );
}

/** A run on a phone: its result, duration and cost, which a tap opens. */
function RunLine({
  run,
  durationMs,
  now,
}: {
  run: Omit<Run, "kind" | "report">;
  durationMs: number | null;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const status = RUN_STATUS[run.status];
  const running = run.status === "running";
  const elapsed = runDuration(
    { status: run.status, startedAt: run.startedAt, durationMs },
    now,
  );
  const icon = STATUS_ICON[run.status];
  return (
    <div className="run-line" data-status={run.status}>
      <button
        type="button"
        className="run-line-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span className={`run-status run-status-${status.tone}`}>
          {icon ? (
            <Icon name={icon} className="size-icon" />
          ) : (
            <span className="live-dot" aria-hidden="true" />
          )}
        </span>
        <span className="run-line-text">
          <strong>
            {running
              ? `${run.agent} is working`
              : `Run ${status.label.toLowerCase()}`}
          </strong>
          {[
            running
              ? workingFor(now - Date.parse(run.startedAt))
              : elapsed !== null && formatDuration(elapsed),
            money(run.costUsd),
          ]
            .filter(Boolean)
            .map((fact) => ` · ${fact}`)}
        </span>
        <Icon name="chevron-down" className="run-chevron size-icon" />
      </button>
      {open && (
        <div id={id} className="run-line-open">
          <p className="run-line-title">{run.title}</p>
          {run.summary && <p>{run.summary}</p>}
          <RunLog id={run.id} queued={run.status === "queued"} />
          <Link
            to="/runs/$runId"
            params={{ runId: String(run.id) }}
            className="run-line-link"
          >
            Open run
          </Link>
        </div>
      )}
    </div>
  );
}

/** Opened only: the stream starts when the card opens and stops when it closes. */
function RunLog({ id, queued }: { id: number; queued: boolean }) {
  const log = useRunLog(id);
  return (
    <LogView entries={log.entries} ended={log.ended} queued={queued} compact />
  );
}

/** A mention the Foreman routed to an agent, as Policy allowed it (#150). */
function RoutedCard({
  routed,
}: {
  routed: NonNullable<
    Extract<ConversationEntryDto, { kind: "message" }>["routed"]
  >;
}) {
  return (
    <section className="routed-card" aria-label={`Routed to ${routed.agent}`}>
      <p className="routed-title">
        <Icon name="workflow" className="size-icon-sm" />
        Routed to <strong>@{routed.agent}</strong>
      </p>
      <ul className="routed-facts">
        <li>
          {routed.action === "follow_up"
            ? "Follow-up in its session"
            : "New run"}
        </li>
        <li className="routed-ok">
          <Icon name="circle-check" className="size-icon-sm" />
          Policy allows it
        </li>
        <li className="tabular-nums">
          run {routed.runs.used} of {routed.runs.max}
        </li>
        <li className="tabular-nums">
          ${routed.budget.usedUsd.toFixed(2)} of $
          {routed.budget.limitUsd.toFixed(2)}
        </li>
      </ul>
    </section>
  );
}
