import { Link } from "@tanstack/react-router";
import type { ConversationWorkItemDto } from "../../../src/web/api.ts";
import { usePhone } from "../../app/phone";
import { Icon } from "../../ui/icons";
import { TONE_TEXT } from "../../ui/tone";
import { QuestionAsk, SpecAsk } from "../item/ask-card";
import { STAGE } from "./threads";

/** The PR's number, as "PR #12"; the URL when it is not a GitHub PR link. */
const prLabel = (url: string) => {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  return number ? `PR #${number}` : url;
};

/**
 * The Work Items a Conversation made, each live (#180): its Stage and PR,
 * and what it needs from the Operator, answered here: approve its Spec or
 * answer its Question without leaving the thread.
 */
export function WorkItemCards({ items }: { items: ConversationWorkItemDto[] }) {
  if (!items.length) return null;
  return (
    <ul className="work-cards" aria-label="Work Items made here">
      {items.map((item) => (
        <li key={item.id} className="work-card">
          <WorkItemCard item={item} />
        </li>
      ))}
    </ul>
  );
}

function WorkItemCard({ item }: { item: ConversationWorkItemDto }) {
  const stage = STAGE[item.stage];
  const needs = item.needsYou;
  const approval = needs?.approval;
  // A phone's thread has one text field, its composer.
  const thread = usePhone() ? item.id : undefined;
  return (
    <>
      <p className="work-card-head">
        <Link
          to="/items/$itemId"
          params={{ itemId: String(item.id) }}
          className="work-card-title"
        >
          <span className="tabular-nums">#{item.id}</span> {item.title}
        </Link>
        <span className={`work-card-stage ${TONE_TEXT[stage.tone]}`}>
          {stage.label}
        </span>
        {item.prUrl && (
          <a href={item.prUrl} className="work-card-pr">
            <Icon name="git-pull-request" className="size-icon-sm" />
            {prLabel(item.prUrl)}
          </a>
        )}
      </p>
      {needs?.kind === "spec" && approval ? (
        <SpecAsk
          thread={thread}
          card={{
            kind: "spec",
            approvalId: approval.id,
            prompt: approval.prompt,
            refUrl: approval.refUrl,
            refLabel: approval.refUrl ? prLabel(approval.refUrl) : null,
          }}
        />
      ) : needs?.kind === "question" && approval ? (
        <QuestionAsk
          thread={thread}
          card={{
            kind: "question",
            approvalId: approval.id,
            prompt: approval.prompt,
            options: approval.options,
            askedAt: "",
          }}
        />
      ) : needs ? (
        <p className="work-card-needs">
          <Icon name="circle-alert" className="size-icon-sm shrink-0" />
          <span>
            <strong>{needs.label}.</strong> {needs.summary}{" "}
            <Link to="/items/$itemId" params={{ itemId: String(item.id) }}>
              Open
            </Link>
          </span>
        </p>
      ) : null}
    </>
  );
}
