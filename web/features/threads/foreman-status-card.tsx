import { lastEventAt, useLiveState } from "../../app/live-events";
import { useKeyboardOpen } from "../../app/phone";
import type {
  ConversationDeltaDto,
  ConversationTurnDto,
} from "../../../src/web/api.ts";
import { useNow } from "../item/item-cards";
import {
  cardSize,
  elapsed,
  type ForemanStatus,
  foremanStatus,
  lastUpdate,
  ringCount,
  statusText,
} from "./foreman-status";
import { toolNoun } from "./tools";

/**
 * What the Foreman has started, docked above a phone's composer (#43): one
 * ring for each new tool, and words that never claim more than the server
 * sends. The status region stays while the card is hidden, so a screen reader
 * hears each state once; the times, which tick, stay out of it.
 */
export function ForemanStatusCard({
  turns,
  delta,
  last,
  stopAccepted,
  home,
}: {
  turns: readonly ConversationTurnDto[];
  delta: ConversationDeltaDto | null;
  last: "tool" | "text" | null;
  stopAccepted: boolean;
  home: boolean;
}) {
  const live = useLiveState();
  const keyboard = useKeyboardOpen();
  const status = foremanStatus({
    turns,
    delta,
    last,
    live,
    stopAccepted,
    lastEventAt: lastEventAt(),
  });
  const size = cardSize({ status, keyboardOpen: keyboard });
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
        <Card status={status} text={text} compact={size === "compact"} />
      )}
    </div>
  );
}

function Card({
  status,
  text,
  compact,
}: {
  status: Exclude<ForemanStatus, { kind: "hidden" }>;
  text: ReturnType<typeof statusText>;
  compact: boolean;
}) {
  const now = useNow(1000);
  const rings = ringCount(status.tools);
  const since = status.kind === "reconnecting" ? null : status.since;
  const note =
    status.kind === "reconnecting"
      ? [lastUpdate(status.lastEventAt, now), text.note]
          .filter(Boolean)
          .join(" ")
      : text.note;
  const time = since && (
    <span className="status-card-time">{elapsed(since, now)}</span>
  );
  return (
    <div
      className="status-card"
      data-kind={status.kind}
      data-compact={compact || undefined}
      aria-hidden="true"
    >
      {!compact && (
        <span className="status-drum">
          <span className="status-core" />
          {Array.from({ length: rings }, (_, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: A ring is its place, from the centre out.
              key={index}
              className="status-ring"
              data-outer={index === rings - 1 || undefined}
            />
          ))}
        </span>
      )}
      <div className="status-card-text">
        {!compact && (
          <p className="status-card-first">
            <span className="truncate">{text.first}</span>
            {time}
          </p>
        )}
        <p className="status-card-main">
          <span>{text.main}</span>
          {compact && time}
        </p>
        {!compact && note && <p className="status-card-note">{note}</p>}
      </div>
    </div>
  );
}
