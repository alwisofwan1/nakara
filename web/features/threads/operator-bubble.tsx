import type { ReactNode } from "react";
import { timeOfDay } from "../../lib/format";

export const Time = ({ at }: { at: string }): ReactNode => (
  <time className="message-time" dateTime={at} title={at}>
    {timeOfDay(at)}
  </time>
);

/**
 * What the Operator said, at the right of a phone's thread (#43): the text in
 * a bubble, then its files, its source and time under it.
 */
export function OperatorBubble({
  via,
  at,
  after,
  children,
}: {
  via?: string | null | undefined;
  at: string;
  /** Shown under the bubble: the message's files. */
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="message message-mine" data-author="operator">
      <span className="sr-only">You</span>
      {children && <div className="bubble">{children}</div>}
      {after}
      <p className="message-mine-meta">
        {via && <span>via {via}</span>}
        <Time at={at} />
      </p>
    </article>
  );
}
