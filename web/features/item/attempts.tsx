import { Link } from "@tanstack/react-router";
import { pickAttempt } from "../../lib/api";
import type { Tone } from "../../../src/web/api.ts";
import { TONE_FILL, TONE_TEXT } from "../../ui/tone";
import { FormError, type Item, money, useItemMutation } from "./item-cards";

type Attempt = Item["attempts"][number];

const STATUS: Record<Attempt["status"], { label: string; tone: Tone }> = {
  running: { label: "Running", tone: "building" },
  reported: { label: "Pushed", tone: "reviewing" },
  out: { label: "Out", tone: "muted" },
  picked: { label: "Picked", tone: "handoff" },
  discarded: { label: "Discarded", tone: "muted" },
};

const VERIFY: Record<
  NonNullable<Attempt["verify"]>,
  { label: string; tone: Tone }
> = {
  passed: { label: "verify passed", tone: "handoff" },
  failed: { label: "verify failed", tone: "bad" },
  error: { label: "verify could not run", tone: "attention" },
};

/**
 * The item's Best-of-N attempts (#23): how each ended, its verify, size and
 * cost, why it was picked or is out, and the Operator's pick while it is open.
 */
export function Attempts({ item }: { item: Item }) {
  const pick = useItemMutation((attempt: number) =>
    pickAttempt(item.id, attempt),
  );
  if (!item.attempts.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Attempts">
      <h2 className="pane-heading">Attempts</h2>
      <ul className="flex flex-col gap-2">
        {item.attempts.map((a) => {
          const status = STATUS[a.status];
          const verify = a.verify ? VERIFY[a.verify] : null;
          return (
            <li
              key={a.attempt}
              className="flex flex-col gap-1 rounded-control border border-line px-3 py-2"
            >
              <div className="flex items-center gap-2 text-meta">
                <span
                  className={`h-2 w-2 shrink-0 rounded-chip ${TONE_FILL[status.tone]}`}
                />
                {a.runId === null ? (
                  <span className="font-medium">Attempt {a.attempt}</span>
                ) : (
                  <Link
                    to="/runs/$runId"
                    params={{ runId: String(a.runId) }}
                    className="font-medium hover:underline"
                  >
                    Attempt {a.attempt}
                  </Link>
                )}
                <span className={`grow text-caption ${TONE_TEXT[status.tone]}`}>
                  {status.label}
                </span>
                <span className="text-caption tabular-nums">
                  {money(a.costUsd)}
                </span>
              </div>
              <p className="truncate text-caption text-muted" title={a.branch}>
                {a.branch}
                {a.head && ` · ${a.head}`}
              </p>
              {(verify || a.diffStat) && (
                <p className="text-caption">
                  {verify && (
                    <span className={TONE_TEXT[verify.tone]}>
                      {verify.label}
                    </span>
                  )}
                  {verify && a.diffStat && " · "}
                  {a.diffStat && (
                    <span className="text-muted">{a.diffStat}</span>
                  )}
                </p>
              )}
              {a.reason && (
                <p
                  className="line-clamp-3 text-caption text-muted"
                  title={a.reason}
                >
                  {a.reason}
                </p>
              )}
              {item.attemptsPickOpen && a.status === "reported" && (
                <button
                  type="button"
                  className="ghost self-start"
                  disabled={pick.isPending}
                  onClick={() => pick.mutate(a.attempt)}
                >
                  Pick this one
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <FormError error={pick.error} />
    </section>
  );
}
