import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  answerApproval,
  pullRequestQuery,
  raiseRunLimit,
  retryItem,
} from "../../lib/api";
import { useDecisions } from "../../app/decisions";
import { Icon, type IconName } from "../../ui/icons";
import { MarkdownText } from "../../ui/markdown";
import { TONE_TEXT } from "../../ui/tone";
import {
  Actions,
  CancelButton,
  RaiseBudgetButton,
  type Card,
  CHECKS_LABEL,
  FormError,
  type Item,
  Linkified,
  MergeButton,
  money,
  pausedAt,
  RequestChanges,
  useItemMutation,
} from "./item-cards";
import { approveSpec, sendAnswer } from "../needs-you/decide";
import { approvalKey } from "../needs-you/needs-you";
import { prVerifyLine } from "./pr-verify";
import { saidAbove } from "./said-above";

// What waits on the Operator, as an amber ask card in the conversation: the
// spec to approve, the Foreman's question, the PR to merge, or a paused item.
// Answered, it leaves a resolved line (see the conversation).

/** The ask card for the item's state, or nothing when nothing waits on the Operator. */
export function AskCard({ item }: { item: Item }) {
  const { card } = item;
  const said = "prompt" in card && saidAbove(item.conversation, card.prompt);
  switch (card.kind) {
    case "spec":
      return <SpecAsk card={card} said={said} />;
    case "question":
      return <QuestionAsk card={card} said={said} />;
    case "pr":
      return <HandoffAsk item={item} card={card} />;
    case "failed": {
      const limit = pausedAt(item);
      return limit ? <PausedAsk item={item} limit={limit} /> : null;
    }
    default:
      return null;
  }
}

function AskShell({
  icon,
  label,
  children,
}: {
  icon: IconName;
  label: string;
  children: ReactNode;
}) {
  return (
    <section aria-label="Action" className="ask-card">
      <h2 className="ask-label">
        <Icon name={icon} className="size-icon-sm" />
        {label}
      </h2>
      {children}
    </section>
  );
}

function Chip({
  href,
  tone,
  children,
}: {
  href?: string;
  tone?: "ok" | "bad" | "muted";
  children: ReactNode;
}) {
  const className = `ask-chip${tone ? ` ask-chip-${tone}` : ""}`;
  return href ? (
    <a href={href} className={className}>
      {children}
    </a>
  ) : (
    <span className={className}>{children}</span>
  );
}

/** On a phone: the Work Item, whose thread has the text field. */
type ThreadOf = { id: number; factory: string; title: string };

export function SpecAsk({
  card,
  said = false,
  thread,
}: {
  card: Card<"spec">;
  /** The Work Item whose thread takes the changes; else a field here does. */
  thread?: ThreadOf | undefined;
  /** The message right above says it, so the card does not repeat it. */
  said?: boolean;
}) {
  const { pending, decide } = useDecisions();
  const [changes, setChanges] = useState<string | null>(null);
  // Several asks may share a page: a Conversation's cards (#180).
  const changesId = useId();
  const mutation = useItemMutation(
    (decision: { decision: "approve" | "reject"; answer: string }) =>
      answerApproval(card.approvalId, decision),
  );
  return (
    <AskShell icon="file-text" label="Spec waits for your approval">
      {!said && <MarkdownText text={card.prompt} />}
      {card.refUrl && (
        <ul className="ask-chips" aria-label="Spec">
          <li>
            <Chip href={card.refUrl}>
              <Icon name="git-pull-request" className="size-icon-sm" />
              {card.refLabel ?? "Draft PR"}
            </Chip>
          </li>
        </ul>
      )}
      {changes !== null && (
        <>
          <label className="sr-only" htmlFor={changesId}>
            What should change
          </label>
          <textarea
            id={changesId}
            rows={3}
            className="input"
            placeholder="Say what should change in the spec"
            value={changes}
            onChange={(event) => setChanges(event.target.value)}
          />
        </>
      )}
      <FormError error={mutation.error} />
      <Actions>
        {changes === null ? (
          <>
            <button
              type="button"
              className="primary"
              disabled={
                mutation.isPending || pending.has(approvalKey(card.approvalId))
              }
              onClick={() =>
                thread
                  ? decide(approveSpec(card.approvalId, thread))
                  : mutation.mutate({ decision: "approve", answer: "" })
              }
            >
              Approve spec
            </button>
            {thread === undefined ? (
              <button
                type="button"
                className="ghost bg-bg"
                onClick={() => setChanges("")}
              >
                Request changes
              </button>
            ) : (
              <ThreadLink item={thread.id}>Request changes</ThreadLink>
            )}
            {card.refUrl && (
              <a href={card.refUrl} className="ghost bg-bg">
                Read the spec
              </a>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="primary"
              disabled={!changes.trim() || mutation.isPending}
              onClick={() =>
                mutation.mutate({ decision: "reject", answer: changes.trim() })
              }
            >
              Send changes
            </button>
            <button
              type="button"
              className="ghost bg-bg"
              onClick={() => setChanges(null)}
            >
              Back
            </button>
          </>
        )}
      </Actions>
    </AskShell>
  );
}

/**
 * A phone's thread has one text field (docs/specs/phone-redesign-3.md): what a
 * Conversation's card would take in its own is written in the item's thread.
 */
function ThreadLink({ item, children }: { item: number; children: ReactNode }) {
  return (
    <Link
      to="/items/$itemId"
      params={{ itemId: String(item) }}
      className="ghost bg-bg"
    >
      {children}
    </Link>
  );
}

/** One row per suggested answer, sent on click. */
export function SuggestedAnswers({
  card,
  undoable,
}: {
  card: Card<"question">;
  /** On a phone an answer can be undone: which Work Item it is for. */
  undoable?: { factory: string; title: string } | undefined;
}) {
  const { pending, decide } = useDecisions();
  const mutation = useItemMutation((text: string) =>
    answerApproval(card.approvalId, { decision: "answer", answer: text }),
  );
  if (!card.options.length) return null;
  return (
    <>
      <ul className="ask-options" aria-label="Suggested answers">
        {card.options.map((option) => (
          <li key={option}>
            <button
              type="button"
              className="ask-option"
              disabled={
                mutation.isPending || pending.has(approvalKey(card.approvalId))
              }
              onClick={() =>
                undoable
                  ? decide(sendAnswer(card.approvalId, option, undoable))
                  : mutation.mutate(option)
              }
            >
              <span>{option}</span>
              <Icon name="send" className="size-icon-sm" />
            </button>
          </li>
        ))}
      </ul>
      <FormError error={mutation.error} />
    </>
  );
}

/** The Foreman's question: one chip per suggested answer, or an answer of the Operator's own. */
export function QuestionAsk({
  card,
  said = false,
  thread,
}: {
  card: Card<"question">;
  /** The Work Item whose thread takes the answer; else a field here does. */
  thread?: ThreadOf | undefined;
  /** The message right above says it, so the card does not repeat it. */
  said?: boolean;
}) {
  const [answer, setAnswer] = useState("");
  const answerId = useId();
  const mutation = useItemMutation((text: string) =>
    answerApproval(card.approvalId, { decision: "answer", answer: text }),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (answer.trim()) mutation.mutate(answer.trim());
  };
  return (
    <AskShell icon="message-circle-question" label="The Foreman asks you">
      {!said && <MarkdownText text={card.prompt} />}
      <SuggestedAnswers card={card} undoable={thread} />
      {thread === undefined ? (
        <form onSubmit={submit} className="grid gap-2">
          <label className="ask-hint" htmlFor={answerId}>
            {card.options.length > 0
              ? "Or write your own answer"
              : "Your answer"}
          </label>
          <div className="ask-answer">
            <textarea
              id={answerId}
              rows={1}
              placeholder="Type an answer…"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
            />
            <button
              type="submit"
              className="primary flex shrink-0 items-center gap-1"
              disabled={!answer.trim() || mutation.isPending}
            >
              <Icon name="send" className="h-3 w-3" />
              Send answer
            </button>
          </div>
          <FormError error={mutation.error} />
        </form>
      ) : (
        <Actions>
          <ThreadLink item={thread.id}>Write an answer</ThreadLink>
        </Actions>
      )}
    </AskShell>
  );
}

/** Nakara merges only a Pull Request whose checks passed, or that has none. */
export const isGreen = (pr: { checks: string } | undefined) =>
  pr?.checks === "passing" || pr?.checks === "none";

/** What the Operator checks before a merge. */
export function HandoffFacts({
  item,
  card,
  children,
}: {
  item: Item;
  card: Card<"pr">;
  children?: ReactNode;
}) {
  const { data: pr, error } = useQuery(pullRequestQuery(item.id));
  const verifyLine = prVerifyLine(item.verify);
  return (
    <>
      <p className="ask-title">
        <a href={card.prUrl} className="hover:underline">
          {pr ? pr.title : card.prLabel}
        </a>
      </p>
      <p className="ask-hint">
        {pr && `${card.prLabel} · ${pr.repo} · ${pr.head} → ${pr.base} · `}
        {card.reviews.used} of {card.reviews.max} reviews ·{" "}
        {card.revisions.used} of {card.revisions.max} revisions
      </p>
      {!pr && (
        <p className="ask-hint">
          {error ? error.message : "Loading the pull request…"}
        </p>
      )}
      <ul className="ask-chips" aria-label="Handoff checks">
        {pr && (
          <li>
            <Chip
              tone={
                pr.checks === "passing"
                  ? "ok"
                  : pr.checks === "failing"
                    ? "bad"
                    : "muted"
              }
            >
              <Icon
                name={pr.checks === "failing" ? "circle-x" : "circle-check"}
                className="size-icon-sm"
              />
              CI: {CHECKS_LABEL[pr.checks]} on{" "}
              <span className="font-mono" title={pr.headSha}>
                {pr.headSha.slice(0, 7)}
              </span>
            </Chip>
          </li>
        )}
        {card.gateChecks.map((check) => (
          <li key={check.check}>
            <Chip tone={check.met ? "ok" : "muted"}>
              <Icon
                name={check.met ? "circle-check" : "square"}
                className="size-icon-sm"
              />
              {check.label} {check.met ? "met" : "not met"}
            </Chip>
          </li>
        ))}
        {pr && (
          <li>
            <Chip>
              <span className="text-ok">+{pr.additions}</span>
              <span className="text-bad">−{pr.deletions}</span>
            </Chip>
          </li>
        )}
      </ul>
      {verifyLine && (
        <p className={`text-caption ${TONE_TEXT[verifyLine.tone]}`}>
          {verifyLine.text}
          {verifyLine.code && (
            <>
              {" "}
              <span className="font-mono">{verifyLine.code}</span>
            </>
          )}
        </p>
      )}
      {children}
      {pr?.review && (
        <p role="note" className="ask-hint">
          {pr.review === "changes"
            ? "A reviewer asked for changes on GitHub, so GitHub refuses the merge until they approve."
            : pr.adminMerge
              ? "GitHub asks for an approval. This factory lets you merge without it."
              : "GitHub asks for an approval, so approve the pull request there first. You cannot approve one that your own account opened: give agents a separate account, or allow merges with admin rights in this factory's Settings."}
        </p>
      )}
    </>
  );
}

function HandoffAsk({ item, card }: { item: Item; card: Card<"pr"> }) {
  const { data: pr } = useQuery(pullRequestQuery(item.id));
  const green = isGreen(pr);
  return (
    <AskShell icon="git-pull-request" label="Handoff: confirm the merge">
      <HandoffFacts item={item} card={card}>
        <p className="ask-hint">
          The foreman asks to merge this. Nakara merges only after you confirm
          here; you can also merge on GitHub.
        </p>
      </HandoffFacts>
      <Actions>
        {/* Hidden until the checks are green, as the server refuses otherwise. */}
        {pr && green && (
          <MergeButton
            itemId={item.id}
            prLabel={card.prLabel}
            headSha={pr.headSha}
            admin={pr.review === "approval" && pr.adminMerge}
          />
        )}
        <a
          href={card.prUrl}
          className={`${green ? "ghost bg-bg" : "primary"} flex items-center gap-1`}
        >
          <Icon name="github" className="h-3 w-3" />
          Open PR on GitHub
        </a>
        <a
          href={`${card.prUrl}/files`}
          className="ghost flex items-center gap-1 bg-bg"
        >
          <Icon name="file-text" className="h-3 w-3" />
          View diff
        </a>
        <RequestChanges itemId={item.id} prLabel={card.prLabel} />
      </Actions>
    </AskShell>
  );
}

function PausedAsk({
  item,
  limit,
}: {
  item: Item;
  limit: "budget" | "run-limit";
}) {
  const { budget, runLimit } = item;
  const retry = useItemMutation(() => retryItem(item.id));
  const raiseRuns = useItemMutation(() => raiseRunLimit(item.id));
  const busy = retry.isPending || raiseRuns.isPending;
  const card = item.card.kind === "failed" ? item.card : null;
  const detail = card?.detail ?? null;
  const held = budget.exhausted
    ? "Raise the budget first"
    : runLimit.exhausted
      ? "Raise the run limit first"
      : undefined;
  return (
    <AskShell
      icon="pause"
      label={
        limit === "budget" ? "Paused at its Budget" : "Paused at its run limit"
      }
    >
      <p className="ask-title">
        {limit === "budget"
          ? `${money(budget.usedUsd)} of ${money(budget.limitUsd)} spent`
          : `${runLimit.used} of ${runLimit.max} runs used`}
      </p>
      {/* The amounts are written above the bar. */}
      <div className="ask-bar" aria-hidden="true" />
      {detail && (
        <p className="ask-text whitespace-pre-wrap">
          <Linkified text={detail} />
        </p>
      )}
      <FormError error={retry.error ?? raiseRuns.error} />
      <Actions>
        {card?.lastRun && (
          <button
            type="button"
            className="ghost flex items-center gap-1 bg-bg"
            disabled={busy || Boolean(held)}
            title={held}
            onClick={() => {
              raiseRuns.reset();
              retry.mutate(undefined);
            }}
          >
            <Icon name="rotate-ccw" className="h-3 w-3" />
            Retry
          </button>
        )}
        {budget.exhausted && (
          <RaiseBudgetButton item={item} className="primary" />
        )}
        {runLimit.exhausted && (
          <button
            type="button"
            className={`${budget.exhausted ? "ghost bg-bg" : "primary"} flex items-center gap-1`}
            disabled={busy}
            onClick={() => raiseRuns.mutate(undefined)}
          >
            <Icon name="plus" className="h-3 w-3" />
            Raise run limit +10
          </button>
        )}
        <CancelButton item={item} label="Cancel item" />
      </Actions>
    </AskShell>
  );
}
