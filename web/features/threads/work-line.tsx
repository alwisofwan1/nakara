import type { ReactNode } from "react";

/**
 * Who is at work, in one line over a phone's composer: a dot, what it does,
 * how long, a note that gives way first, and Stop as its children.
 */
export function WorkLine({
  kind,
  live,
  lead,
  time,
  rest,
  spoken = true,
  children,
}: {
  kind?: string;
  /** The dot is green and breathes; else it is still and grey. */
  live: boolean;
  lead: string;
  time: string | null;
  rest?: ReactNode;
  /** False where a live region says the same. */
  spoken?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="work-line" data-kind={kind}>
      <span
        className={live ? "live-dot" : "work-line-idle"}
        aria-hidden="true"
      />
      <p className="work-line-text" aria-hidden={!spoken || undefined}>
        <span className="work-line-lead">{lead}</span>
        {time && <span className="work-line-time">{time}</span>}
        {rest && <span className="work-line-rest">{rest}</span>}
      </p>
      {children}
    </div>
  );
}
