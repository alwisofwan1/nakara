import type {
  ConversationDeltaDto,
  ConversationTurnDto,
} from "../../../src/web/api.ts";
import { lastEventAt, useLiveState } from "../../app/live-events";
import { useNow } from "../item/item-cards";
import {
  elapsed,
  type ForemanStatus,
  foremanStatus,
  lastUpdate,
  lineText,
  statusText,
} from "./foreman-status";
import { WorkLine } from "./work-line";
import { toolNoun } from "./tools";

/**
 * What the Foreman does, in one line over a phone's composer, with Stop: words
 * that never claim more than the server sends. The status region stays while
 * the line is hidden, so a screen reader hears each state once; the times,
 * which tick, stay out of it.
 */
export function ForemanStatusLine({
  turns,
  delta,
  last,
  stopAccepted,
  home,
  stopping,
  onStop,
}: {
  turns: readonly ConversationTurnDto[];
  delta: ConversationDeltaDto | null;
  last: "tool" | "text" | null;
  stopAccepted: boolean;
  home: boolean;
  /** Stop was pressed and is on its way. */
  stopping: boolean;
  onStop: () => void;
}) {
  const live = useLiveState();
  const status = foremanStatus({
    turns,
    delta,
    last,
    live,
    stopAccepted,
    lastEventAt: lastEventAt(),
  });
  const text =
    status.kind === "hidden" ? null : statusText(status, toolNoun, home);
  return (
    <div className="status-region">
      <p className="sr-only" role="status">
        {text &&
          [text.first, text.main, text.note]
            .filter(Boolean)
            .map((part) => part?.replace(/\.$/, ""))
            .join(". ")}
      </p>
      {status.kind !== "hidden" && text && (
        <Line status={status} text={text} home={home}>
          <button
            type="button"
            className="work-line-stop"
            aria-label="Stop the answer"
            disabled={stopping || status.kind === "stopping"}
            // The field keeps its focus, and with it the keyboard.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onStop}
          >
            Stop
          </button>
        </Line>
      )}
    </div>
  );
}

function Line({
  status,
  text,
  home,
  children,
}: {
  status: Exclude<ForemanStatus, { kind: "hidden" }>;
  text: ReturnType<typeof statusText>;
  home: boolean;
  children: React.ReactNode;
}) {
  const now = useNow(1000);
  const { lead, rest } = lineText(status, text, home);
  const since = status.kind === "reconnecting" ? null : status.since;
  const ago =
    status.kind === "reconnecting" ? lastUpdate(status.lastEventAt, now) : null;
  return (
    <WorkLine
      kind={status.kind}
      live={status.kind === "working" || status.kind === "writing"}
      lead={lead}
      time={since && elapsed(since, now)}
      rest={[ago, rest].filter(Boolean).join(" ")}
      spoken={false}
    >
      {children}
    </WorkLine>
  );
}
