import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useDecisions } from "../../app/decisions";
import { pullRequestQuery, raiseRunLimit } from "../../lib/api";
import { Icon, type IconName } from "../../ui/icons";
import { MarkdownText } from "../../ui/markdown";
import { HandoffFacts, isGreen, SuggestedAnswers } from "./ask-card";
import {
  Actions,
  CancelButton,
  type Card,
  FormError,
  type Item,
  Linkified,
  MergeButton,
  money,
  pausedAt,
  RaiseBudgetButton,
  useItemMutation,
} from "./item-cards";
import { approveSpec, retryRun } from "../needs-you/decide";
import { approvalKey, stateKey } from "../needs-you/needs-you";
import { saidAbove } from "./said-above";

/**
 * What waits on the Operator, inside a phone's composer above its one text
 * field (docs/specs/phone-redesign-3.md, behavior 13): the title, what it says,
 * and the buttons. What is written instead goes in the field
 * (composer-purpose.ts). Over the keyboard only the title stays.
 */
export function PhoneAsk({
  item,
  changing,
  onChanging,
}: {
  item: Item;
  /** Request changes was pressed: the field takes the changes. */
  changing: boolean;
  onChanging: (changing: boolean) => void;
}) {
  const { card } = item;
  const { pending } = useDecisions();
  const busy =
    "approvalId" in card && pending.has(approvalKey(card.approvalId));
  if (changing && (card.kind === "spec" || card.kind === "pr"))
    return (
      <Shell
        icon="message-square"
        title={`Changes to ${card.kind === "pr" ? card.prLabel : "the Spec"}`}
        end={
          <button
            type="button"
            className="composer-ask-cancel"
            onClick={() => onChanging(false)}
          >
            Cancel
          </button>
        }
      />
    );
  const request = (
    <button
      type="button"
      className="ghost bg-bg"
      disabled={busy}
      onClick={() => onChanging(true)}
    >
      Request changes
    </button>
  );
  switch (card.kind) {
    case "question":
      return <Question item={item} card={card} />;
    case "spec":
      return <Spec item={item} card={card} request={request} />;
    case "pr":
      return <Handoff item={item} card={card} request={request} />;
    case "failed":
      return <Paused item={item} card={card} />;
    default:
      return null;
  }
}

function Shell({
  icon,
  title,
  end,
  actions,
  children,
}: {
  icon: IconName;
  title: string;
  end?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section aria-label="Action" className="composer-ask">
      <div className="composer-ask-head">
        <h2 className="composer-ask-title">
          <Icon name={icon} className="size-icon shrink-0" />
          <span className="truncate">{title}</span>
        </h2>
        {end}
      </div>
      {children && <div className="composer-ask-body">{children}</div>}
      {actions && <Actions>{actions}</Actions>}
    </section>
  );
}

function Question({ item, card }: { item: Item; card: Card<"question"> }) {
  const said = saidAbove(item.conversation, card.prompt);
  return (
    <Shell icon="message-circle-question" title="The Foreman asks you">
      {(!said || card.options.length > 0) && (
        <>
          {!said && <MarkdownText text={card.prompt} />}
          <SuggestedAnswers card={card} undoable={item} />
        </>
      )}
    </Shell>
  );
}

function Spec({
  item,
  card,
  request,
}: {
  item: Item;
  card: Card<"spec">;
  request: ReactNode;
}) {
  const said = saidAbove(item.conversation, card.prompt);
  const { pending, decide } = useDecisions();
  return (
    <Shell
      icon="file-text"
      title="Spec waits for your approval"
      actions={
        <>
          <button
            type="button"
            className="primary"
            disabled={pending.has(approvalKey(card.approvalId))}
            onClick={() => decide(approveSpec(card.approvalId, item))}
          >
            Approve Spec
          </button>
          {request}
          {card.refUrl && (
            <a href={card.refUrl} className="ghost bg-bg">
              Read the Spec
            </a>
          )}
        </>
      }
    >
      {!said && <MarkdownText text={card.prompt} />}
    </Shell>
  );
}

function Handoff({
  item,
  card,
  request,
}: {
  item: Item;
  card: Card<"pr">;
  request: ReactNode;
}) {
  const { data: pr } = useQuery(pullRequestQuery(item.id));
  const green = isGreen(pr);
  return (
    <Shell
      icon="git-pull-request"
      title="Handoff: confirm the merge"
      actions={
        <>
          {pr && green && (
            <MergeButton
              itemId={item.id}
              prLabel={card.prLabel}
              headSha={pr.headSha}
              admin={pr.review === "approval" && pr.adminMerge}
            />
          )}
          {request}
          <a href={card.prUrl} className={green ? "ghost bg-bg" : "primary"}>
            Open PR
          </a>
          <a href={`${card.prUrl}/files`} className="ghost bg-bg">
            View diff
          </a>
        </>
      }
    >
      <HandoffFacts item={item} card={card} />
    </Shell>
  );
}

/** Stopped at its budget or its run limit, or after a run that failed. */
function Paused({ item, card }: { item: Item; card: Card<"failed"> }) {
  const { budget, runLimit } = item;
  const limit = pausedAt(item);
  const { pending, decide } = useDecisions();
  const raiseRuns = useItemMutation(() => raiseRunLimit(item.id));
  const busy = raiseRuns.isPending || pending.has(stateKey("failed", item.id));
  return (
    <Shell
      icon={limit ? "pause" : "circle-alert"}
      title={
        limit === "budget"
          ? "Paused at its Budget"
          : limit
            ? "Paused at its run limit"
            : card.reason
      }
      actions={
        <>
          {budget.exhausted && (
            <RaiseBudgetButton item={item} className="primary" />
          )}
          {runLimit.exhausted && (
            <button
              type="button"
              className={budget.exhausted ? "ghost bg-bg" : "primary"}
              disabled={busy}
              onClick={() => raiseRuns.mutate(undefined)}
            >
              Raise run limit +10
            </button>
          )}
          {/* At a limit the server refuses it, so it is not offered. */}
          {card.lastRun && !limit && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => decide(retryRun(item.id, item))}
            >
              Retry
            </button>
          )}
          {!budget.exhausted && (
            <RaiseBudgetButton item={item} className="ghost bg-bg" />
          )}
          <CancelButton item={item} label="Cancel item" />
        </>
      }
    >
      <p className="ask-hint">
        {[
          `${money(budget.usedUsd)} of ${money(budget.limitUsd)} spent`,
          `${runLimit.used} of ${runLimit.max} runs used`,
          !limit && card.lastRun && `last run ${card.lastRun.agent} failed`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {card.detail && (
        <p className="ask-text whitespace-pre-wrap">
          <Linkified text={card.detail} />
        </p>
      )}
      <FormError error={raiseRuns.error} />
    </Shell>
  );
}
