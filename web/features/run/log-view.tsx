import { useLayoutEffect, useRef } from "react";
import type { LogEntry, LogState } from "./log";

const ENTRY_TONE: Record<LogEntry["kind"], string> = {
  text: "text-log-text",
  tool: "text-log-hunk",
  output: "text-log-faint",
  error: "text-log-bad",
  meta: "text-log-faint",
  raw: "text-log-faint",
};

/**
 * A run's transcript in the dark log style, following its end while the
 * reader is at the bottom. In a run card it is shorter and numbers its lines.
 */
export function LogView({
  entries,
  ended,
  queued,
  compact = false,
}: {
  entries: LogState["entries"];
  ended: boolean;
  queued: boolean;
  /** Inside a run card: a shorter box, with line numbers. */
  compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Scroll whenever entries grow.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [entries.length]);
  return (
    <div
      ref={ref}
      role="log"
      aria-label="Run log"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable log must be reachable by keyboard.
      tabIndex={0}
      onScroll={(event) => {
        const el = event.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className={
        compact
          ? "run-log"
          : "flex max-h-log min-h-panel flex-col gap-1 overflow-auto rounded-control bg-log-bg p-4 font-mono text-meta text-log-text"
      }
    >
      {entries.length === 0 && (
        <p className="text-log-faint">
          {ended
            ? "No log was recorded."
            : queued
              ? "Waiting for the run to start…"
              : "Waiting for output…"}
        </p>
      )}
      {entries.map((entry, index) => {
        const line = entry.detail ? (
          <details key={entry.id} className={ENTRY_TONE[entry.kind]}>
            <summary className="cursor-pointer">{entry.text}</summary>
            <pre className="whitespace-pre-wrap">{entry.detail}</pre>
          </details>
        ) : (
          <p
            key={entry.id}
            className={`whitespace-pre-wrap ${ENTRY_TONE[entry.kind]}`}
          >
            {entry.text}
          </p>
        );
        return compact ? (
          <div key={entry.id} className="run-log-line">
            <span className="run-log-number" aria-hidden="true">
              {index + 1}
            </span>
            {line}
          </div>
        ) : (
          line
        );
      })}
      {!ended && entries.length > 0 && (
        <p className="log-cursor" aria-hidden="true">
          ▍
        </p>
      )}
    </div>
  );
}
