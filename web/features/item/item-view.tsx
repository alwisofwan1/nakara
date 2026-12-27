import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { raiseReviewLimit } from "../../lib/api";
import { formatDuration, relativeTime, runDuration } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { useDocked, usePhone } from "../../app/phone";
import { useStickInElement } from "../../lib/stick-in-element";
import { NewBelow } from "../threads/new-below";
import { AskCard } from "./ask-card";
import { Attempts } from "./attempts";
import { Composer } from "./composer";
import { Conversation } from "./conversation";
import { ConversationLink, ThreadHeader } from "./thread-header";
import { LinkedItemLink, WaitingNote, WaitsForList } from "./item-links";
import { showsWaitsFor } from "./links";
import {
  ActionCard,
  VerifyCard,
  BudgetBar,
  CancelButton,
  FormError,
  GateChecks,
  type Item,
  money,
  RaiseBudgetButton,
  reviewsUsedUp,
  RUN_STATUS,
  useItemMutation,
  useNow,
} from "./item-cards";
import { TONE_FILL, TONE_TEXT } from "../../ui/tone";

/**
 * A work item's body: its header, conversation and properties. As a page it
 * scrolls with the window and keeps Properties beside the thread. In the
 * Threads panel (`panel`) it reads like a Slack thread: a compact header,
 * the conversation scrolling on its own and opening at its newest message,
 * and the ask card and composer pinned under it; Properties are the panel
 * bar's Details.
 */
export function ItemView({
  item,
  panel = false,
}: {
  item: Item;
  panel?: boolean;
}) {
  // Relative times only change by the minute; live durations tick on their own.
  const now = useNow(30_000);
  if (panel) return <PanelItemView item={item} now={now} />;
  return (
    <div className="flex flex-col gap-6">
      <ThreadHeader
        item={item}
        actions={!item.closed && <CancelButton item={item} />}
      />
      <div className="item-body">
        <section
          className="flex min-w-0 flex-col gap-4"
          aria-label="Conversation"
        >
          <Conversation item={item} now={now} />
          <WaitingNote item={item} />
          <ActionCard item={item} now={now} />
          <VerifyCard item={item} />
          {!item.closed && <Composer item={item} />}
        </section>
        <Properties item={item} now={now} />
      </div>
    </div>
  );
}

/** What changes as a thread grows, so a new one shows as new activity. */
const threadKeys = (item: Item) => [
  ...item.conversation.map((entry) => `${entry.kind}:${entry.id}`),
  ...(item.card.kind === "live" ? [`live:${item.card.run.id}`] : []),
  `card:${item.card.kind}`,
];

function PanelItemView({ item, now }: { item: Item; now: number }) {
  const scroller = useRef<HTMLDivElement>(null);
  const bottom = useStickInElement(scroller, item.id, threadKeys(item));
  const foot = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  useDocked(foot, phone);
  const toNewest = () => {
    bottom.jump(false);
    scroller.current?.focus();
  };
  return (
    <div className="item-panel">
      <ThreadHeader
        item={item}
        compact
        actions={!item.closed && <CancelButton item={item} />}
      />
      <section
        ref={scroller}
        className="item-panel-scroll"
        aria-label="Conversation"
        data-thread-scroll=""
        // Focusable, so PageUp, PageDown, Home and End scroll it.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region takes focus to scroll by keyboard.
        tabIndex={0}
      >
        <Conversation item={item} now={now} fold ask={false} bubbles={phone} />
      </section>
      <div className="item-panel-foot" ref={foot}>
        <NewBelow shown={bottom.newBelow} onJump={() => bottom.jump()} />
        <div className="item-panel-actions">
          <WaitingNote item={item} />
          <AskCard item={item} />
          <ActionCard item={item} now={now} />
          <VerifyCard item={item} />
        </div>
        {!item.closed && (
          <Composer item={item} onUpFromEmpty={toNewest} phone={phone} />
        )}
      </div>
    </div>
  );
}

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 text-meta">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

/**
 * Reviews used of the item's limit. Once the PR has used every review, the
 * Operator can add one, so the foreman may review again.
 */
function ReviewsProp({ item }: { item: Item }) {
  const { used, max } = item.counters.reviews;
  const raise = useItemMutation(() => raiseReviewLimit(item.id));
  const usedUp = used >= max;
  const offer = reviewsUsedUp(item);
  return (
    <Prop label="Reviews">
      <span className="flex items-center justify-end gap-2">
        <span className={usedUp ? "text-attn" : undefined}>
          {used} of {max}
        </span>
        {offer && (
          <button
            type="button"
            className="ghost flex items-center gap-1"
            disabled={raise.isPending}
            onClick={() => raise.mutate(undefined)}
          >
            <Icon name="plus" className="h-3 w-3" />
            Add review
          </button>
        )}
      </span>
      <FormError error={raise.error} />
    </Prop>
  );
}

export function Properties({ item, now: page }: { item: Item; now: number }) {
  const running = item.runs.some((run) => run.status === "running");
  const ticking = useNow(running ? 1000 : 60_000);
  const now = Math.max(page, ticking);
  const { details, budget, counters } = item;
  const links = [
    { label: "Issue", link: details.issue },
    { label: "Spec", link: details.specPr },
    {
      label: "Pull request",
      link: details.pr && {
        ...details.pr,
        label: `${details.pr.label}${details.pr.merged ? " (merged)" : ""}`,
      },
    },
  ];
  return (
    <aside className="item-properties" aria-label="Properties">
      <section className="flex flex-col gap-2">
        <h2 className="pane-heading">Details</h2>
        <dl className="flex flex-col gap-2">
          <Prop label="Status">
            <span className={TONE_TEXT[item.status.tone]}>
              {item.status.label}
            </span>
          </Prop>
          <Prop label="Source">{details.source}</Prop>
          {item.fromConversation && (
            <Prop label="Conversation">
              <ConversationLink from={item.fromConversation} />
            </Prop>
          )}
          {showsWaitsFor(item.links.waitsFor) && (
            <Prop label="Waits for">
              <WaitsForList links={item.links.waitsFor} />
            </Prop>
          )}
          {item.links.waitedBy.length > 0 && (
            <Prop label="Waited on by">
              {item.links.waitedBy.map((link, index) => (
                <span key={link.id}>
                  {index > 0 && ", "}
                  <LinkedItemLink link={link} />
                </span>
              ))}
            </Prop>
          )}
          <Prop label="Repository">{details.repo ?? "—"}</Prop>
          <Prop label="Automation">{details.automation ?? "—"}</Prop>
          <Prop label="Requester">{details.requester ?? "—"}</Prop>
          {item.requestEdited && (
            <Prop label="Request">
              <span className={TONE_TEXT.attention}>
                Changed after labelling
              </span>
            </Prop>
          )}
          <Prop label="Created">
            <time dateTime={details.createdAt} title={details.createdAt}>
              {relativeTime(details.createdAt, now)}
            </time>
          </Prop>
          {links.map(
            ({ label, link }) =>
              link && (
                <Prop key={label} label={label}>
                  <a href={link.url} className="text-accent hover:underline">
                    {link.label}
                  </a>
                </Prop>
              ),
          )}
        </dl>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="pane-heading">Budget</h2>
        <p className="flex justify-between text-meta">
          <span>
            {money(budget.usedUsd)} of {money(budget.limitUsd)}
          </span>
          <span className="text-muted">{Math.round(budget.ratio * 100)}%</span>
        </p>
        <BudgetBar {...budget} />
        {!item.closed && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {budget.low && (
              <span className="text-caption text-attn">
                Close to its limit. At the limit, work stops.
              </span>
            )}
            <RaiseBudgetButton item={item} />
          </div>
        )}
        <dl className="flex flex-col gap-2">
          <ReviewsProp item={item} />
          <Prop label="Revisions">
            {counters.revisions.used} of {counters.revisions.max}
          </Prop>
          <Prop label="Runs">
            <span className={item.runLimit.exhausted ? "text-bad" : undefined}>
              {item.runLimit.used} of {item.runLimit.max}
            </span>
          </Prop>
          {counters.attempts > 1 && (
            <Prop label="Attempts">Best of {counters.attempts}</Prop>
          )}
        </dl>
      </section>
      {item.handoffGate.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="pane-heading">Handoff Gate</h2>
          <p className="text-meta text-muted">
            Pushed to the PR and CI passes, plus:
          </p>
          <GateChecks checks={item.handoffGate} />
        </section>
      )}
      <Attempts item={item} />
      {item.agentCosts.length > 0 && (
        <section
          className="flex flex-col gap-2"
          aria-labelledby={`costs-${item.id}`}
        >
          <h2 id={`costs-${item.id}`} className="pane-heading">
            Cost by agent
          </h2>
          <dl className="flex flex-col gap-2">
            {item.agentCosts.map(({ agent, runs, costUsd }) => (
              <Prop key={agent} label={agent}>
                <span className="text-caption text-muted">
                  {runs} {runs === 1 ? "run" : "runs"} ·{" "}
                </span>
                <span className="tabular-nums">{money(costUsd)}</span>
              </Prop>
            ))}
          </dl>
        </section>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="pane-heading">Runs</h2>
        {item.runs.length === 0 ? (
          <p className="text-meta text-muted">No runs yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {item.runs.map((run) => {
              const duration = runDuration(run, now);
              return (
                <li key={run.id}>
                  <Link
                    to="/runs/$runId"
                    params={{ runId: String(run.id) }}
                    className="flex items-center gap-2 rounded-control py-1 text-meta hover:bg-soft"
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-chip ${TONE_FILL[RUN_STATUS[run.status].tone]}`}
                      title={RUN_STATUS[run.status].label}
                    />
                    <span className="font-medium">{run.name}</span>
                    <span className="sr-only">
                      , {RUN_STATUS[run.status].label.toLowerCase()}
                    </span>
                    <span className="min-w-0 grow truncate text-caption text-muted">
                      {run.model}
                    </span>
                    <span className="text-caption text-muted">
                      {run.turns !== null
                        ? `${run.turns} turn${run.turns === 1 ? "" : "s"}`
                        : duration === null
                          ? "—"
                          : formatDuration(duration)}
                    </span>
                    <span className="text-caption tabular-nums">
                      {money(run.costUsd)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}
