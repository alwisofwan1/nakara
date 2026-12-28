import { Link } from "@tanstack/react-router";
import { FactoryAvatar, useFactories } from "../../app/factory";
import { usePhone } from "../../app/phone";
import { Icon } from "../../ui/icons";
import { type Item, money } from "./item-cards";
import { LinkFacts } from "./item-links";
import { isLive } from "./links";

/** The seven stages a work item moves through; a spec is part of planning. */
const STEPS = [
  "intake",
  "triage",
  "planning",
  "building",
  "reviewing",
  "handoff",
  "complete",
] as const;
type Step = { key: string; label: string; state: "done" | "current" | "todo" };

function steps(item: Item): Step[] {
  const spec = item.progress.find((step) => step.key === "spec");
  return STEPS.map((key) => {
    const step = item.progress.find((s) => s.key === key);
    const label = step?.label ?? key;
    if (key === "planning" && spec?.state === "current")
      return { key, label, state: "current" };
    // A complete item has every step done; it stands at Complete.
    if (key === "complete" && item.stage === "complete")
      return { key, label, state: "current" };
    const state = step?.state === "skipped" ? "done" : (step?.state ?? "todo");
    return { key, label, state };
  });
}

/** What the item is doing, or what it waits for, and the pill's look for it. */
function itemStatus(item: Item): { label: string; look: string } {
  const current = steps(item).find((step) => step.state === "current");
  const [label, look] =
    item.stage === "complete" || item.stage === "cancelled"
      ? [item.stage === "complete" ? "Complete" : "Cancelled", "status-closed"]
      : item.needsYou.kind === "failed"
        ? [item.needsYou.label ?? "Paused", "status-paused"]
        : item.needsYou.kind !== "none"
          ? ["Needs you", "status-needs-you"]
          : [current?.label ?? item.stage, "status-stage"];
  return { label, look };
}

/** Its status as one pill. */
function StatusPill({ item }: { item: Item }) {
  const { label, look } = itemStatus(item);
  return (
    <span className={`status-pill ${look}`}>
      {isLive(item.agent) && !item.closed && (
        <>
          <span className="live-dot" aria-hidden="true" />
          <span className="sr-only">Running: </span>
        </>
      )}
      {label}
    </span>
  );
}

/**
 * A work item's thread header: where it lives and how it stands, its
 * title, the facts the Operator checks first, and its stage.
 */
export function ThreadHeader({
  item,
  actions,
  compact = false,
}: {
  item: Item;
  /** Buttons beside the title, such as Cancel. */
  actions?: React.ReactNode;
  /**
   * In the Threads panel: the title, the status and one line of facts (PR,
   * budget, stage). The rest is in the panel's Details.
   */
  compact?: boolean;
}) {
  const factory = useFactories()?.find((f) => f.slug === item.factory);
  const phone = usePhone();
  const { details, budget } = item;
  const all = steps(item);
  const at = all.findIndex((step) => step.state === "current");
  const current = all[at];
  const high = budget.low || budget.exhausted;
  const budgetFact = (
    <li className="thread-fact">
      <span className="sr-only">Budget: </span>
      <span
        className="thread-budget"
        data-high={high || undefined}
        aria-hidden="true"
      >
        <span style={{ width: `${Math.min(1, budget.ratio) * 100}%` }} />
      </span>
      {money(budget.usedUsd)} of {money(budget.limitUsd)}
    </li>
  );
  const prFact = details.pr && (
    <li className="thread-fact">
      <Icon
        name={details.pr.merged ? "git-merge" : "git-pull-request"}
        className="size-icon"
      />
      <a href={details.pr.url}>{details.pr.label}</a>
      {details.pr.merged ? " merged" : item.closed ? "" : " open"}
    </li>
  );
  const stageFact = (
    <li className="thread-fact">
      <span
        className="thread-step-dot"
        data-state="current"
        aria-hidden="true"
      />
      Stage: {current?.label ?? item.stage}
      <span className="text-faint">
        {" "}
        · {at + 1} of {all.length}
      </span>
    </li>
  );
  // A phone's own header has the title, budget and Cancel (#43).
  if (compact && phone)
    return (
      <ul className="thread-facts phone-facts" aria-label="Facts">
        <li className="thread-fact">
          {item.stage === "cancelled" ? (
            "Cancelled"
          ) : (
            <>
              <span className="phone-stage" aria-hidden="true">
                {all.map((step, index) => (
                  <i key={step.key} data-done={index <= at || undefined} />
                ))}
              </span>
              {current?.label ?? item.stage}, {at + 1} of {all.length}
            </>
          )}
        </li>
        {prFact}
      </ul>
    );
  if (compact)
    return (
      <header className="thread-header thread-header-compact">
        <div className="flex items-start gap-3">
          <h1 className="thread-header-title min-w-0 flex-1">{item.title}</h1>
          <StatusPill item={item} />
          {actions}
        </div>
        <ul className="thread-facts" aria-label="Facts">
          {prFact}
          {budgetFact}
          {stageFact}
        </ul>
      </header>
    );
  return (
    <header className="thread-header">
      <div className="thread-header-meta">
        {factory && (
          <FactoryAvatar
            name={factory.name}
            color={factory.avatarColor}
            size="md"
          />
        )}
        {item.factory && (
          <Link
            to="/f/$slug/threads"
            params={{ slug: item.factory }}
            className="thread-header-factory"
          >
            #{item.factory}
          </Link>
        )}
        <span className="font-mono">#{item.id}</span>
        {details.repo && (
          <span className="min-w-0 truncate font-mono">{details.repo}</span>
        )}
        <span className="ml-auto">
          <StatusPill item={item} />
        </span>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <h1 className="thread-header-title">{item.title}</h1>
        {actions}
      </div>
      <ul className="thread-facts" aria-label="Facts">
        {prFact}
        {budgetFact}
        {details.issue && (
          <li className="thread-fact">
            <Icon name="github" className="size-icon" />
            <a href={details.issue.url}>{details.issue.label}</a>
          </li>
        )}
        {details.specPr && (
          <li className="thread-fact">
            <Icon name="file-text" className="size-icon" />
            <a href={details.specPr.url}>{details.specPr.label}</a>
          </li>
        )}
        <li className="thread-fact">
          <Icon name="user" className="size-icon" />
          {details.requester ?? "You"} · {details.source}
        </li>
        {item.fromConversation && (
          <li className="thread-fact">
            <Icon name="message-square" className="size-icon" />
            <ConversationLink from={item.fromConversation} />
          </li>
        )}
        <LinkFacts item={item} />
        {/* Below the drawer breakpoint the steps hide; the stage is a fact. */}
        <li className="thread-fact thread-fact-stage">
          Stage: {current?.label ?? item.stage}
        </li>
      </ul>
      <ol
        className="thread-steps"
        aria-label={`Stage: ${current?.label ?? item.stage}, step ${at + 1} of ${all.length}`}
      >
        {all.map((step) => (
          <li
            key={step.key}
            className="thread-step"
            data-state={step.state}
            aria-current={step.state === "current" ? "step" : undefined}
          >
            <span className="thread-step-bar" />
            <span className="thread-step-label">
              {step.label}
              {step.state === "done" && (
                <span className="sr-only"> (done)</span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </header>
  );
}

/** The Conversation a Work Item was made from (#145): its factory's Threads. */
export function ConversationLink({
  from,
}: {
  from: NonNullable<Item["fromConversation"]>;
}) {
  return from.factory ? (
    <Link
      to="/f/$slug/threads"
      params={{ slug: from.factory }}
      search={{ conversation: from.id }}
    >
      {from.title}
    </Link>
  ) : (
    <Link to="/home" search={{ conversation: from.id }}>
      {from.title}
    </Link>
  );
}
