import { type RefObject, useRef, useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useDecisions } from "../../app/decisions";
import { useDocked } from "../../app/phone";
import { answerApproval, runQuery, sendItemMessage } from "../../lib/api";
import { useStickInElement } from "../../lib/stick-in-element";
import { StopRunButton } from "../run/stop-run";
import { approvalKey } from "../needs-you/needs-you";
import { NewBelow } from "../threads/new-below";
import { WorkLine } from "../threads/work-line";
import { Composer } from "./composer";
import { composerPurpose } from "./composer-purpose";
import { Conversation, workingFor } from "./conversation";
import {
  ActionCard,
  type Card,
  type Item,
  useNow,
  VerifyCard,
} from "./item-cards";
import { WaitingNote } from "./item-links";
import { PhoneAsk } from "./phone-ask";
import { threadKeys } from "./thread-keys";
import { ThreadHeader } from "./thread-header";

/**
 * A Work Item's thread on a phone (docs/specs/phone-redesign-3.md): its facts,
 * the conversation with what it ended in, one line for the agent at work, and
 * one composer that holds what waits on the Operator.
 */
export function PhoneItemView({ item }: { item: Item }) {
  const now = useNow(30_000);
  const scroller = useRef<HTMLDivElement>(null);
  const bottom = useStickInElement(scroller, item.id, threadKeys(item));
  const foot = useRef<HTMLDivElement>(null);
  useDocked(foot);
  const { card } = item;
  return (
    <div className="item-panel">
      <ThreadHeader item={item} compact />
      <section
        ref={scroller}
        className="item-panel-scroll"
        aria-label="Conversation"
        data-thread-scroll=""
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region takes focus to scroll by keyboard.
        tabIndex={0}
      >
        <Conversation item={item} now={now} fold ask={false} phone />
        {/* The thread's end: what it waits for, and how it closed. */}
        <div className="phone-thread-end">
          <WaitingNote item={item} />
          <VerifyCard item={item} />
          {item.closed && <ActionCard item={item} now={now} />}
        </div>
      </section>
      <div className="item-panel-foot" ref={foot}>
        <NewBelow shown={bottom.newBelow} onJump={() => bottom.jump()} />
        {card.kind === "live" && <RunLine card={card} />}
        {!item.closed && (
          <ItemComposer
            item={item}
            onSent={() => bottom.jump(false)}
            onUpFromEmpty={() => {
              bottom.jump(false);
              scroller.current?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The agent at work, in one line over the composer. */
function RunLine({ card }: { card: Card<"live"> }) {
  const { run } = card;
  const now = useNow(1000);
  // Only the dialog's wording depends on the runner; the run page query has it.
  const docker = useQuery(runQuery(run.id)).data?.docker ?? false;
  const running = run.status === "running";
  return (
    <WorkLine
      live={running}
      lead={running ? `${run.agent} is working` : `${run.agent} is queued`}
      time={running ? workingFor(now - Date.parse(run.startedAt)) : null}
      rest={
        <Link to="/runs/$runId" params={{ runId: String(run.id) }}>
          Open run
        </Link>
      }
    >
      {running && (
        <StopRunButton
          run={{ id: run.id, status: run.status, docker }}
          className="work-line-stop"
        />
      )}
    </WorkLine>
  );
}

function ItemComposer({
  item,
  onSent,
  onUpFromEmpty,
}: {
  item: Item;
  onSent: () => void;
  onUpFromEmpty: () => void;
}) {
  const { card } = item;
  const input: RefObject<HTMLTextAreaElement | null> = useRef(null);
  // Request changes belongs to what it was pressed on: a newer Spec, or the
  // Pull Request after it, starts with its buttons again.
  const ask =
    card.kind === "spec"
      ? `spec:${card.approvalId}`
      : card.kind === "pr"
        ? `pr:${card.prUrl}`
        : null;
  const router = useRouter();
  const [changes, setChanges] = useState<string | null>(() =>
    router.history.location.state.changes ? ask : null,
  );
  const { pending } = useDecisions();
  const changing = ask !== null && changes === ask;
  const purpose = composerPurpose(card, changing);
  const send = (text: string) => {
    if (card.kind === "question")
      return answerApproval(card.approvalId, {
        decision: "answer",
        answer: text,
      });
    if (changing && card.kind === "spec")
      return answerApproval(card.approvalId, {
        decision: "reject",
        answer: text,
      });
    if (changing && card.kind === "pr")
      return sendItemMessage(
        item.id,
        `Changes requested on ${card.prLabel}:\n\n${text}`,
      );
    return sendItemMessage(item.id, text);
  };
  return (
    <Composer
      item={item}
      onUpFromEmpty={onUpFromEmpty}
      phone={{
        purpose,
        input,
        send,
        busy:
          (card.kind === "question" || changing) &&
          "approvalId" in card &&
          pending.has(approvalKey(card.approvalId)),
        onSent: () => {
          setChanges(null);
          onSent();
        },
        above: (
          <PhoneAsk
            item={item}
            changing={changing}
            onChanging={(on) => {
              setChanges(on ? ask : null);
              if (on) input.current?.focus();
            }}
          />
        ),
      }}
    />
  );
}
