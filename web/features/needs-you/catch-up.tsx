import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { InboxEntryDto } from "../../../src/web/api.ts";
import type { Decision } from "../../app/decision-queue";
import { useDecisions } from "../../app/decisions";
import { useDocked } from "../../app/phone";
import { useBack } from "../../app/phone-bar";
import { inboxQuery, itemQuery, pullRequestQuery } from "../../lib/api";
import { plural } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { MarkdownText } from "../../ui/markdown";
import { age } from "../inbox/inbox-list";
import { HandoffFacts, isGreen } from "../item/ask-card";
import { MergeButton, money, RaiseBudgetButton } from "../item/item-cards";
import { STAGE } from "../threads/threads";
import { approveSpec, retryRun, sendAnswer } from "./decide";
import { entryIcon, entryKey, entryLabel, inOrder, wayOf } from "./needs-you";
import { RaiseRuns } from "./phone-needs-you";
import {
  changeRound,
  decided,
  openRound,
  outcome,
  pass,
  type Round,
  refused,
  undone,
  useRound,
} from "./round";
import { leave, useSwipe } from "./swipe";

/**
 * Catch up (docs/specs/phone-redesign-3.md, 24 to 28): what waits, one decision
 * per card, in the list's order.
 */
export function CatchUp({ factory }: { factory: string | undefined }) {
  const { data, isError } = useQuery(inboxQuery(factory));
  const { pending } = useDecisions();
  // The round is this history entry's: Back from a thread returns to its card.
  const router = useRouter();
  const [id] = useState(
    () => router.history.location.state.__TSR_key ?? "first",
  );
  const round = useRound(id);
  const waiting = (data?.entries ?? []).filter(
    (entry) => !pending.has(entryKey(entry)),
  );
  const open = useRef(waiting);
  open.current = waiting;
  const loaded = data !== undefined;
  useEffect(() => {
    if (!loaded) return;
    const { blocked, ready } = inOrder(open.current);
    openRound(id, [...blocked, ...ready]);
  }, [loaded, id]);
  const keys = new Set(waiting.map(entryKey));
  const card = round?.cards[round.at];
  return (
    <section className="catch-up" aria-label="Catch up">
      <Head round={round} />
      {!round ? (
        <p role="status" className="phone-list-empty">
          {isError ? "Unable to load what waits. Retrying…" : "Loading…"}
        </p>
      ) : card ? (
        <Deck
          key={entryKey(card)}
          id={id}
          entry={card}
          next={round.cards[round.at + 1]}
          gone={!keys.has(entryKey(card))}
        />
      ) : (
        <End round={round} waiting={keys} pending={pending} />
      )}
    </section>
  );
}

function Head({ round }: { round: Round | undefined }) {
  const { href, back } = useBack();
  const total = round?.cards.length ?? 0;
  const at = round?.at ?? 0;
  const running = at < total;
  return (
    <>
      <header className="catch-up-head">
        <a
          href={href}
          className="phone-button"
          aria-label="Close"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            back();
          }}
        >
          <Icon name="x" className="size-avatar" />
        </a>
        <p className="catch-up-name">{running && "Catch up"}</p>
        <p className="catch-up-count">
          {running && (
            <>
              <span className="sr-only">Decision </span>
              {at + 1} of {total}
            </>
          )}
        </p>
      </header>
      {running && (
        <div className="catch-up-steps" aria-hidden="true">
          {round?.cards.map((one, index) => (
            <i
              key={entryKey(one)}
              data-step={index < at ? "past" : index === at ? "now" : undefined}
            />
          ))}
        </div>
      )}
    </>
  );
}

function Deck({
  id,
  entry,
  next,
  gone,
}: {
  id: string;
  entry: InboxEntryDto;
  next: InboxEntryDto | undefined;
  gone: boolean;
}) {
  const key = entryKey(entry);
  const card = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  useDocked(foot);
  const [leaving, setLeaving] = useState(false);
  // The next card is loaded before it is on top.
  useQuery({ ...itemQuery(next?.itemId ?? 0), enabled: next !== undefined });
  useQuery({
    ...pullRequestQuery(next?.itemId ?? 0),
    enabled: next?.kind === "pr",
  });
  // A screen reader hears each new card; the one that opens the page, too.
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  const go = async (way: "left" | "up") => {
    if (leaving) return;
    setLeaving(true);
    await leave(card.current, way);
    changeRound(id, (round) => pass(round, key));
  };
  const skip = () => void go("left");
  /** Done by a dialog, which has no Undo. */
  const done = (what: string) => {
    changeRound(id, (round) =>
      decided(round, key, { doing: what, done: what }),
    );
    void go("up");
  };
  const { decide } = useDecisions();
  const choose = (decision: Decision) => {
    const held = decide({
      ...decision,
      onUndo: () => changeRound(id, (round) => undone(round, key)),
      onRefused: () => changeRound(id, (round) => refused(round, key)),
    });
    if (!held) return;
    changeRound(id, (round) => decided(round, key, decision));
    void go("up");
  };
  useSwipe(card, skip);
  const over = gone && !leaving;
  return (
    <>
      <div className="catch-up-deck">
        {next && (
          <div className="catch-up-card catch-up-under" aria-hidden="true">
            <p className="catch-up-kind">
              <Icon name={entryIcon(next)} className="size-icon-rail" />
              {entryLabel(next)}
            </p>
            <p className="catch-up-title">{next.title}</p>
          </div>
        )}
        <article ref={card} className="catch-up-card" aria-labelledby={key}>
          <div className="catch-up-scroll">
            <p className="catch-up-kind">
              <Icon name={entryIcon(entry)} className="size-icon-rail" />
              {entryLabel(entry)}
            </p>
            <h1 id={key} ref={title} tabIndex={-1} className="catch-up-title">
              {entry.title}
            </h1>
            {over ? (
              <p role="status" className="catch-up-text">
                This no longer waits for you. It was decided elsewhere, or the
                Work Item moved on.
              </p>
            ) : (
              <Body entry={entry} disabled={leaving} onChoose={choose} />
            )}
            <Link {...thread(entry)} className="catch-up-thread">
              Open the thread
            </Link>
          </div>
        </article>
      </div>
      <div className="catch-up-foot" ref={foot}>
        {over ? (
          <button type="button" className="catch-up-main" onClick={skip}>
            Next
          </button>
        ) : (
          <>
            <div className="catch-up-actions">
              <Actions
                entry={entry}
                disabled={leaving}
                onChoose={choose}
                onDone={done}
              />
            </div>
            <button
              type="button"
              className="catch-up-skip"
              disabled={leaving}
              onClick={skip}
            >
              Skip for now
            </button>
          </>
        )}
      </div>
    </>
  );
}

const thread = (entry: InboxEntryDto) =>
  ({
    to: "/f/$slug/threads",
    params: { slug: entry.factory },
    search: { item: entry.itemId },
  }) as const;

function Body({
  entry,
  disabled,
  onChoose,
}: {
  entry: InboxEntryDto;
  disabled: boolean;
  onChoose: (decision: Decision) => void;
}) {
  const { data: item } = useQuery(itemQuery(entry.itemId));
  const { approval } = entry;
  const facts: [string, ReactNode][] = [
    ["Waiting for", age(entry.at)],
    [
      "Spent",
      item
        ? `${money(item.budget.usedUsd)} of ${money(item.budget.limitUsd)}`
        : money(entry.costUsd),
    ],
  ];
  if (item && entry.kind === "failed")
    facts.push(["Runs", `${item.runLimit.used} of ${item.runLimit.max}`]);
  return (
    <>
      <p className="catch-up-where">
        #{entry.factory} · Work Item #{entry.itemId}
        {item && ` · ${STAGE[item.stage].label}`}
      </p>
      {entry.kind === "pr" && item?.card.kind === "pr" ? (
        <div className="catch-up-pr">
          <HandoffFacts item={item} card={item.card} />
        </div>
      ) : (
        <div className="catch-up-text">
          <MarkdownText text={approval?.prompt ?? entry.summary} />
        </div>
      )}
      {approval && approval.options.length > 0 && (
        <ul className="catch-up-options" aria-label="Suggested answers">
          {approval.options.map((option) => (
            <li key={option}>
              <button
                type="button"
                className="ask-option"
                disabled={disabled}
                onClick={() => onChoose(sendAnswer(approval.id, option, entry))}
              >
                <span>{option}</span>
                <Icon name="send" className="size-icon-sm" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <dl className="catch-up-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Actions({
  entry,
  disabled,
  onChoose,
  onDone,
}: {
  entry: InboxEntryDto;
  disabled: boolean;
  onChoose: (decision: Decision) => void;
  onDone: (what: string) => void;
}) {
  const { approval } = entry;
  const changes = (
    <Link {...thread(entry)} state={{ changes: true }} className="catch-up-alt">
      Request changes
    </Link>
  );
  switch (wayOf(entry)) {
    case "answer":
      return (
        <Link {...thread(entry)} className="catch-up-alt">
          Write an answer
        </Link>
      );
    case "approve":
      return (
        <>
          {approval && (
            <button
              type="button"
              className="catch-up-main"
              disabled={disabled}
              onClick={() => onChoose(approveSpec(approval.id, entry))}
            >
              Approve Spec
            </button>
          )}
          {changes}
        </>
      );
    case "merge":
      return (
        <>
          <Merge entry={entry} onDone={onDone} />
          {changes}
        </>
      );
    case "budget":
      return <Budget entry={entry} onDone={onDone} />;
    case "runs":
      return (
        <RaiseRuns
          id={entry.itemId}
          className="catch-up-main"
          onDone={() => onDone("Run limit raised")}
        />
      );
    case "retry":
      return (
        <button
          type="button"
          className="catch-up-main"
          disabled={disabled}
          onClick={() => onChoose(retryRun(entry.itemId, entry))}
        >
          Retry
        </button>
      );
    case "thread":
      return (
        <Link {...thread(entry)} className="catch-up-main">
          Reply in the thread
        </Link>
      );
  }
}

/** Only a Pull Request that GitHub can merge offers it. */
function Merge({
  entry,
  onDone,
}: {
  entry: InboxEntryDto;
  onDone: (what: string) => void;
}) {
  const { data: item } = useQuery(itemQuery(entry.itemId));
  const { data: pr } = useQuery(pullRequestQuery(entry.itemId));
  if (item?.card.kind === "pr" && pr && isGreen(pr))
    return (
      <span className="catch-up-merge">
        <MergeButton
          itemId={entry.itemId}
          prLabel={item.card.prLabel}
          headSha={pr.headSha}
          admin={pr.review === "approval" && pr.adminMerge}
          onDone={() => onDone("Merged")}
        />
      </span>
    );
  return (
    entry.prUrl && (
      <a href={entry.prUrl} className="catch-up-main">
        Open PR
      </a>
    )
  );
}

function Budget({
  entry,
  onDone,
}: {
  entry: InboxEntryDto;
  onDone: (what: string) => void;
}) {
  const { data: item } = useQuery(itemQuery(entry.itemId));
  return item ? (
    <RaiseBudgetButton
      item={item}
      className="catch-up-main"
      onRaised={() => onDone("Budget raised")}
    />
  ) : (
    <button type="button" className="catch-up-main" disabled>
      Raise budget
    </button>
  );
}

function End({
  round,
  waiting,
  pending,
}: {
  round: Round;
  waiting: ReadonlySet<string>;
  pending: ReadonlySet<string>;
}) {
  const { decided: made, skipped, arrived } = outcome(round, waiting);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  const left = [
    skipped > 0 &&
      `${plural(skipped, "decision")} you skipped ${skipped === 1 ? "stays" : "stay"} in Needs you.`,
    arrived > 0 &&
      `${arrived} new ${arrived === 1 ? "one" : "ones"} arrived meanwhile.`,
  ].filter(Boolean);
  return (
    <div className="catch-up-end">
      <h1 ref={title} tabIndex={-1} className="catch-up-end-title">
        {left.length > 0 ? "That is the round" : "All caught up"}
      </h1>
      <p className="catch-up-end-text">
        {left.length > 0 ? left.join(" ") : "Nothing waits for you."}
      </p>
      {made.length > 0 && (
        <ul className="catch-up-made" aria-label="Decided">
          {made.map(({ card, doing, done }) => (
            <li key={entryKey(card)}>
              <Icon
                name={pending.has(entryKey(card)) ? "clock" : "check"}
                className="size-icon-rail shrink-0 text-muted"
              />
              <span className="min-w-0">
                {pending.has(entryKey(card)) ? doing : done}
                <span className="block truncate text-muted">{card.title}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link to="/home" className="catch-up-main">
        Back to Home
      </Link>
      {left.length > 0 && (
        <Link to="/inbox" className="catch-up-skip">
          Open Needs you
        </Link>
      )}
    </div>
  );
}
