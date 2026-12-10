import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  answerApproval,
  raiseReviewLimit,
  sendItemMessage,
} from "../../lib/api";
import { formatDuration, relativeTime, runDuration } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { Conversation } from "./conversation";
import { ThreadHeader } from "./thread-header";
import {
  ActionCard,
  VerifyCard,
  BudgetBar,
  CancelButton,
  FormError,
  GateChecks,
  type Item,
  money,
  RUN_STATUS,
  useItemMutation,
  useNow,
} from "./item-cards";
import { TONE_FILL, TONE_TEXT } from "../../ui/tone";

/** A work item's page body: its header, conversation and properties. */
export function ItemView({ item }: { item: Item }) {
  // Relative times only change by the minute; live durations tick on their own.
  const now = useNow(30_000);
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
          <ActionCard item={item} now={now} />
          <VerifyCard item={item} />
          {!item.closed && (
            <Composer
              itemId={item.id}
              question={item.card.kind === "question" ? item.card : null}
            />
          )}
        </section>
        <Properties item={item} now={now} />
      </div>
    </div>
  );
}

/** Messages the factory; while the Foreman asks, it answers the question instead. */
function Composer({
  itemId,
  question,
}: {
  itemId: number;
  question: Extract<Item["card"], { kind: "question" }> | null;
}) {
  const id = useId();
  const [message, setMessage] = useState("");
  const mutation = useItemMutation((text: string) =>
    question
      ? answerApproval(question.approvalId, {
          decision: "answer",
          answer: text,
        })
      : sendItemMessage(itemId, text),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!message.trim()) return;
    mutation.mutate(message.trim(), { onSuccess: () => setMessage("") });
  };
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-control border border-line p-3 focus-within:border-accent"
    >
      <label className="sr-only" htmlFor={id}>
        {question ? "Answer" : "Message the factory"}
      </label>
      <div className="flex items-end gap-2">
        <textarea
          id={id}
          rows={2}
          className="min-w-0 grow resize-y bg-bg text-body outline-none"
          placeholder={
            question ? "Write your own answer…" : "Message the factory…"
          }
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
              submit(event);
          }}
        />
        <button
          type="submit"
          className="primary"
          disabled={!message.trim() || mutation.isPending}
        >
          {question ? "Send answer" : "Send"}
        </button>
      </div>
      <FormError error={mutation.error} />
    </form>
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
  const offer =
    usedUp && !item.closed && item.details.pr && !item.details.pr.merged;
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

function Properties({ item, now: page }: { item: Item; now: number }) {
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
        <BudgetBar ratio={budget.ratio} exhausted={budget.exhausted} />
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
