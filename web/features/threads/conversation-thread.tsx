import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ResizeHandle, THREAD_PANEL } from "../../ui/resize-handle";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ConversationDeltaDto,
  ConversationDetailDto,
  ConversationMessageDto,
  ConversationSummaryDto,
  ReportDto,
} from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import { useToast } from "../../app/toast";
import { useConversationDeltas } from "../../app/live-events";
import { useDocked, useKeyboardOpen, usePhone } from "../../app/phone";
import { useStickInElement } from "../../lib/stick-in-element";
import {
  ApiError,
  archiveConversation,
  conversationQuery,
  makeWorkItem,
  markConversationRead,
  newWorkQuery,
  replyInConversation,
  stopConversation,
  type WorkItemDraft,
} from "../../lib/api";
import { relativeTime, timeOfDay } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { MarkdownText, RefText } from "../../ui/markdown";
import { money } from "../item/item-cards";
import { useFactories } from "../../app/factory";
import { useFactoryMention } from "./factory-mention";
import {
  ConversationTitle,
  PhoneRename,
  useRename,
} from "./conversation-title-view";
import { DeleteConversationsDialog } from "./delete-conversations";
import { GONE } from "./delete-text";
import { ReportCard, reportOf } from "./report-card";
import { newLineBefore, readUpTo } from "./unread";
import { WorkItemCards } from "./work-item-cards";

import { conversationPostId } from "./feed";
import {
  AttachButton,
  ComposerFiles,
  MessageFiles,
  useAttachments,
} from "./composer-files";
import { workChip } from "./composer-layout";
import { lastChange } from "./foreman-status";
import { ForemanStatusCard } from "./foreman-status-card";
import { NewBelow } from "./new-below";
import { OperatorBubble, Time } from "./operator-bubble";
import { PhoneRow } from "./phone-row";
import { PhoneThreadHeader } from "./phone-thread-header";
import { threadMenu } from "./thread-menu";
import { connectorProblems, toolLabel, toolsLine, toolsOf } from "./tools";
import { useComposerTall } from "./use-composer-tall";
import { actionsOf, doneActions } from "./action-text";
import { draftNote, waitsOf, waitsText } from "./offer-links";
import { OfferedActions } from "./offered-actions";

export { conversationPostId };

/** A factory's avatar colour, by slug; undefined for none. */
const useFactoryColor = (slug: string | null | undefined) =>
  useFactories()?.find((f) => f.slug === slug)?.avatarColor || undefined;

const replies = (n: number) => `${n} ${n === 1 ? "reply" : "replies"}`;

/**
 * A link to the feed a Conversation lives in: its factory's Threads, or
 * Home (slug null, #147), with the Conversation open when given.
 */
/** The MCP token an Operator's message came through (#242). */
const viaOf = (meta: unknown): string | undefined => {
  const via = (meta as { via?: unknown } | null)?.via;
  return typeof via === "string" ? via : undefined;
};

function FeedLink({
  slug,
  conversation,
  children,
  ...rest
}: {
  slug: string | null;
  conversation?: number;
  children: ReactNode;
  className?: string;
  "aria-current"?: "page";
  "aria-label"?: string;
  title?: string;
}) {
  const search = conversation === undefined ? {} : { conversation };
  return slug === null ? (
    <Link to="/home" search={search} resetScroll={false} {...rest}>
      {children}
    </Link>
  ) : (
    <Link
      to="/f/$slug/threads"
      params={{ slug }}
      search={search}
      resetScroll={false}
      {...rest}
    >
      {children}
    </Link>
  );
}

/** A Foreman's face; the factory's slug names whose Foreman it is. */
function ForemanFace({
  factory,
  home = false,
}: {
  factory: string | null;
  /** At Home each Foreman wears its factory's colour (#147). */
  home?: boolean;
}) {
  const color = useFactoryColor(home ? factory : null);
  return (
    <span
      className={`agent-avatar ${color ? "" : AGENT_TILE.FOREMAN}`}
      style={color ? { backgroundColor: color } : undefined}
      title={factory ? `Foreman of #${factory}` : "Foreman"}
      aria-hidden="true"
    >
      F
    </span>
  );
}

/**
 * Mark the open Conversation read up to its last message while the tab is
 * visible (#183); a message that comes while the tab is hidden is read once
 * it shows again.
 */
function useMarkRead(
  id: number,
  messages: readonly ConversationMessageDto[] | undefined,
  readMessageId: number | undefined,
) {
  const client = useQueryClient();
  const upTo =
    messages && readMessageId !== undefined
      ? readUpTo(messages, readMessageId)
      : undefined;
  const [visible, setVisible] = useState(
    () => document.visibilityState === "visible",
  );
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  const sent = useRef(0);
  useEffect(() => {
    if (!visible || upTo === undefined || upTo <= sent.current) return;
    sent.current = upTo;
    markConversationRead(id, upTo).then(
      ({ conversation }) => {
        client.setQueryData<ConversationDetailDto>(
          ["conversation", id],
          (old) =>
            old
              ? {
                  ...old,
                  conversation: { ...old.conversation, ...conversation },
                }
              : old,
        );
        void client.invalidateQueries({ queryKey: ["conversations"] });
      },
      () => {
        // Tried again with the next message or visibility change.
        sent.current = 0;
      },
    );
  }, [id, upTo, visible, client]);
}

/**
 * Archive the Conversation, or bring it back (#183). Archived, it leaves the
 * feed; the panel stays open on it.
 */
function useArchive(id: number, archived: boolean) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () => archiveConversation(id, !archived),
    onSuccess: ({ conversation }) => {
      client.setQueryData<ConversationDetailDto>(["conversation", id], (old) =>
        old
          ? { ...old, conversation: { ...old.conversation, ...conversation } }
          : old,
      );
      void client.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (error) => toast({ title: error.message, tone: "bad" }),
  });
}

function ArchiveButton({ id, archived }: { id: number; archived: boolean }) {
  const change = useArchive(id, archived);
  const label = archived ? "Unarchive" : "Archive";
  return (
    <button
      type="button"
      className="channel-icon"
      aria-label={label}
      title={label}
      disabled={change.isPending}
      onClick={() => change.mutate()}
    >
      <Icon
        name={archived ? "archive-restore" : "archive"}
        className="size-icon"
      />
    </button>
  );
}

/** A Conversation in the Threads feed, beside the Work Item posts. */
export function ConversationPost({
  slug,
  conversation,
  selected,
  now,
}: {
  slug: string | null;
  conversation: ConversationSummaryDto;
  selected: boolean;
  now: number;
}) {
  const last = conversation.lastMessage;
  // Unread while the Foreman or Nakara wrote past the read mark (#183); the
  // open one is being read.
  const unread = conversation.unread > 0 && !selected;
  const phone = usePhone();
  if (phone)
    return (
      <PhoneConversationPost
        slug={slug}
        conversation={conversation}
        selected={selected}
        unread={unread}
      />
    );
  if (conversation.report)
    return (
      <ReportPost
        slug={slug}
        conversation={conversation}
        report={conversation.report}
        selected={selected}
        unread={unread}
      />
    );
  return (
    <article
      id={conversationPostId(conversation.id)}
      className="thread-post thread-post-conversation"
      data-selected={selected || undefined}
      data-unread={unread || undefined}
    >
      <span className="thread-avatar thread-avatar-you" aria-hidden="true">
        OP
      </span>
      {unread && (
        <span className="thread-unread-dot" role="img" aria-label="Unread" />
      )}
      <div className="thread-post-body">
        <p className="thread-meta">
          <span className="thread-poster">You</span>
          <span className="thread-via">asked the Foreman</span>
          <time
            dateTime={conversation.createdAt}
            title={conversation.createdAt}
          >
            {timeOfDay(conversation.createdAt)}
          </time>
        </p>
        <h3 className="thread-title">
          <FeedLink
            slug={slug}
            conversation={conversation.id}
            aria-current={selected ? "page" : undefined}
          >
            {conversation.title}
          </FeedLink>
        </h3>
        {(conversation.offerWaiting ||
          conversation.workItems.length > 0 ||
          conversation.files > 0 ||
          unread) && (
          <ul className="thread-tags" aria-label="Status">
            {conversation.offerWaiting && (
              <li className="thread-tag thread-tag-offer">
                <Icon name="sparkles" className="size-icon-sm" />
                Offer waiting
              </li>
            )}
            {conversation.files > 0 && (
              <li className="thread-tag tabular-nums">
                <Icon name="paperclip" className="size-icon-sm" />
                {conversation.files}
                <span className="sr-only">
                  {conversation.files === 1 ? " file" : " files"}
                </span>
              </li>
            )}
            {conversation.workItems.map((itemId) => (
              <li key={itemId} className="thread-tag tabular-nums">
                → #{itemId}
              </li>
            ))}
            {unread && (
              <li className="thread-tag thread-tag-new tabular-nums">
                {conversation.unread} new
              </li>
            )}
          </ul>
        )}
        {conversation.replyCount > 0 && (
          <p className="thread-replies">
            {conversation.foremen.length > 0 && (
              <span className="thread-repliers">
                {conversation.foremen.map((factory) => (
                  <ForemanFace
                    key={factory}
                    factory={factory}
                    home={slug === null}
                  />
                ))}
                <span className="sr-only">
                  {conversation.foremen
                    .map((factory) => `Foreman of #${factory}`)
                    .join(", ")}
                  :
                </span>
              </span>
            )}
            <span className="thread-reply-count">
              {replies(conversation.replyCount)}
            </span>
            {last && (
              <time
                className="text-muted"
                dateTime={last.createdAt}
                title={last.createdAt}
              >
                Last reply {relativeTime(last.createdAt, now)}
              </time>
            )}
          </p>
        )}
      </div>
    </article>
  );
}

/**
 * A Conversation as a phone's row (#43): the number of new messages on its
 * disc, its title, its replies and time, then the tags a post has.
 */
function PhoneConversationPost({
  slug,
  conversation,
  selected,
  unread,
}: {
  slug: string | null;
  conversation: ConversationSummaryDto;
  selected: boolean;
  unread: boolean;
}) {
  const { report, workItems, files, offerWaiting, replyCount } = conversation;
  return (
    <PhoneRow
      id={conversationPostId(conversation.id)}
      className="thread-post-conversation"
      selected={selected}
      icon={report ? "chart" : "message-square"}
      unread={unread ? conversation.unread : 0}
      title={
        <FeedLink
          slug={slug}
          conversation={conversation.id}
          aria-current={selected ? "page" : undefined}
        >
          {conversation.title}
        </FeedLink>
      }
      facts={[
        report && "Report",
        // At Home, whose Foremen answered.
        slug === null &&
          conversation.foremen.map((factory) => `#${factory}`).join(" "),
        unread ? (
          <>
            <b>{conversation.unread} new</b>
            {replyCount > 0 && ` of ${replies(replyCount)}`}
          </>
        ) : (
          replyCount > 0 && replies(replyCount)
        ),
      ]}
      at={conversation.lastMessage?.createdAt ?? conversation.createdAt}
      tags={[
        offerWaiting && (
          <li key="offer" className="thread-tag thread-tag-offer">
            <Icon name="sparkles" className="size-icon-sm" />
            Offer waiting
          </li>
        ),
        files > 0 && (
          <li key="files" className="thread-tag tabular-nums">
            <Icon name="paperclip" className="size-icon-sm" />
            {files}
            <span className="sr-only">{files === 1 ? " file" : " files"}</span>
          </li>
        ),
        ...workItems.map((itemId) => (
          <li key={itemId} className="thread-tag tabular-nums">
            → #{itemId}
          </li>
        )),
      ]}
    >
      {report && <ReportCard report={report} />}
    </PhoneRow>
  );
}

/** A report posted with /report or by the daily digest: the card is the post (#146). */
function ReportPost({
  slug,
  conversation,
  report,
  selected,
  unread,
}: {
  slug: string | null;
  conversation: ConversationSummaryDto;
  report: ReportDto;
  selected: boolean;
  unread: boolean;
}) {
  return (
    <article
      id={conversationPostId(conversation.id)}
      className="thread-post thread-post-conversation"
      data-selected={selected || undefined}
      data-unread={unread || undefined}
    >
      {unread && (
        <span className="thread-unread-dot" role="img" aria-label="Unread" />
      )}
      <span className="thread-avatar thread-avatar-clock" aria-hidden="true">
        <Icon name="chart" className="size-icon" />
      </span>
      <div className="thread-post-body">
        <p className="thread-meta">
          <span className="thread-poster">Nakara</span>
          <span className="thread-via">report · no model run</span>
          <time
            dateTime={conversation.createdAt}
            title={conversation.createdAt}
          >
            {timeOfDay(conversation.createdAt)}
          </time>
        </p>
        <h3 className="thread-title">
          <FeedLink
            slug={slug}
            conversation={conversation.id}
            aria-current={selected ? "page" : undefined}
          >
            {conversation.title}
          </FeedLink>
        </h3>
        <ReportCard report={report} />
      </div>
    </article>
  );
}

/** The turn a message ends: an answer's run, or a notice's turn. */
function turnOf(message: ConversationMessageDto): number | undefined {
  if (message.author === "operator") return undefined;
  const turn =
    message.runId ?? (message.meta as { turn?: number } | null)?.turn;
  return typeof turn === "number" ? turn : undefined;
}

/** A Conversation beside the feed: its messages, the Foreman's answers and a reply box. */
export function ConversationPanel({
  slug,
  id,
}: {
  /** The factory's slug; null for Home (#147). */
  slug: string | null;
  id: number;
}) {
  const query = useQuery(conversationQuery(id));
  const { error } = query;
  // Deleted (#237), here or in another tab: a failed refetch keeps the last
  // data, which must not stay on screen.
  const gone = error instanceof ApiError && error.code === "not_found";
  const data = gone ? undefined : query.data;
  const [deleting, setDeleting] = useState(false);
  const [streaming, setStreaming] = useState<ConversationDeltaDto | null>(null);
  // What the last delta added, for a phone's status card (#43).
  const [last, setLast] = useState<"tool" | "text" | null>(null);
  const latest = useRef<ConversationDeltaDto | null>(null);
  // The turns this tab's Stop was accepted for.
  const [stopped, setStopped] = useState<readonly number[]>([]);
  // A Work Item drafted from an answer; nothing is stored until Create.
  const [draft, setDraft] = useState<WorkItemDraft | null>(null);
  // What the Foreman writes comes on the tab's one stream (#167); its
  // message lands through the Conversation's change, and ends it.
  const ended = useMemo(
    () =>
      new Set(
        (data?.messages ?? [])
          .map(turnOf)
          .filter((t): t is number => t !== undefined),
      ),
    [data?.messages],
  );
  const endedRef = useRef(ended);
  endedRef.current = ended;
  useConversationDeltas(id, (delta) => {
    if (endedRef.current.has(delta.turnId)) return;
    const change = lastChange(latest.current, delta);
    if (change || latest.current?.turnId !== delta.turnId) setLast(change);
    latest.current = delta;
    setStreaming(delta);
  });
  useEffect(() => {
    if (streaming && ended.has(streaming.turnId)) setStreaming(null);
  }, [ended, streaming]);
  const navigate = useNavigate();
  const close = () =>
    void (slug === null
      ? navigate({ to: "/home", search: {}, resetScroll: false })
      : navigate({
          to: "/f/$slug/threads",
          params: { slug },
          search: {},
          resetScroll: false,
        }));
  // Escape closes the panel, unless a field wants it.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !target.closest("input, textarea, select, [role=menu], [role=dialog]")
    )
      close();
  };
  const waiting =
    data?.turns.some((t) => t.status === "queued" || t.status === "running") ??
    false;
  // A turn answers from its start until its message arrives.
  const answering = waiting || streaming !== null;
  const budget = data?.dailyBudget;
  // The read mark the panel opened with (#183): the "New" line stays above
  // what came after it until the panel closes or shows another Conversation.
  const [readAtOpen, setReadAtOpen] = useState<number | undefined>(undefined);
  const openedRead = data?.conversation.readMessageId;
  useEffect(() => {
    if (openedRead !== undefined)
      setReadAtOpen((was) => (was === undefined ? openedRead : was));
  }, [openedRead]);
  const newLine = newLineBefore(data?.messages ?? [], readAtOpen);
  const done = useMemo(
    () => doneActions(data?.messages ?? []),
    [data?.messages],
  );
  useMarkRead(id, data?.messages, openedRead);
  // On a phone (#43) the thread is a column of the visible height: its header,
  // the messages scrolling on their own, and the docked chip, card and reply.
  const phone = usePhone();
  const archived = data ? data.conversation.archivedAt !== null : false;
  const archive = useArchive(id, archived);
  const rename = useRename(id, data?.conversation.title ?? "");
  const scroller = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  useDocked(foot, phone);
  const bottom = useStickInElement(
    scroller,
    data ? id : undefined,
    [
      ...(data?.messages ?? []).map((m) => String(m.id)),
      ...(streaming ? [`turn:${streaming.turnId}`] : []),
    ],
    phone,
  );
  // Opened with unread messages, it starts at their "New" line instead.
  const placedNew = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the read mark it opened with is known.
  useEffect(() => {
    if (!phone || readAtOpen === undefined || placedNew.current) return;
    placedNew.current = true;
    const line = scroller.current?.querySelector(".conversation-new-line");
    if (line) bottom.show(line);
  }, [phone, readAtOpen]);
  const stopAccepted = stopped.some(
    (turn) =>
      streaming?.turnId === turn ||
      data?.turns.some(
        (t) =>
          t.id === turn && (t.status === "queued" || t.status === "running"),
      ),
  );
  const facts = [
    "Read-only",
    archived && "Archived",
    budget &&
      (budget.capUsd === null
        ? `${money(budget.spentUsd)} today`
        : `${money(budget.spentUsd)} of ${money(budget.capUsd)} today`),
  ].filter(Boolean);
  const phoneHeader = rename.edit ? (
    <PhoneRename rename={rename} />
  ) : (
    <PhoneThreadHeader
      slug={slug}
      title={data?.conversation.title ?? "Conversation"}
      facts={facts.join(" · ")}
      entries={
        data
          ? threadMenu({ kind: "conversation", archived, closed: false })
          : []
      }
      onSelect={(entry) => {
        if (entry === "rename") rename.open();
        else if (entry === "delete") setDeleting(true);
        else if (!archive.isPending) archive.mutate();
      }}
    />
  );
  return (
    <aside
      className="thread-panel"
      aria-label={`Conversation #${id}`}
      onKeyDown={onKeyDown}
    >
      <ResizeHandle
        size={THREAD_PANEL}
        edge="left"
        label="Resize the thread panel"
      />
      {phone ? (
        phoneHeader
      ) : (
        <div className="thread-panel-bar">
          <span className="thread-panel-label">
            {slug === null ? (
              <>
                Home{" "}
                <span className="text-muted">
                  · conversation with the Foremen
                </span>
              </>
            ) : (
              <>
                #{slug}{" "}
                <span className="text-muted">
                  · conversation with the Foreman
                </span>
              </>
            )}
          </span>
          {data && (
            <ArchiveButton
              id={id}
              archived={data.conversation.archivedAt !== null}
            />
          )}
          {data && data.conversation.archivedAt !== null && (
            <button
              type="button"
              className="channel-icon"
              aria-label="Delete permanently"
              title="Delete permanently"
              onClick={() => setDeleting(true)}
            >
              <Icon name="trash" className="size-icon" />
            </button>
          )}
          <FeedLink
            slug={slug}
            className="channel-icon thread-close"
            aria-label="Close thread"
            title="Close thread"
          >
            <Icon name="x" className="size-icon-rail" />
          </FeedLink>
        </div>
      )}
      <div ref={scroller} className="thread-panel-body conversation-thread">
        {!data ? (
          <p className="text-meta text-muted" role="status">
            {gone ? GONE : error ? error.message : "Loading…"}
          </p>
        ) : (
          <>
            {phone ? (
              <WorkItemCards items={data.workItems} />
            ) : (
              <header className="conversation-head">
                <ConversationTitle
                  key={id}
                  id={id}
                  title={data.conversation.title}
                />
                <ul className="conversation-pills" aria-label="About">
                  <li className="conversation-pill">
                    <Icon name="eye" className="size-icon-sm" />
                    Read-only
                  </li>
                  {data.conversation.archivedAt !== null && (
                    <li className="conversation-pill">
                      <Icon name="archive" className="size-icon-sm" />
                      Archived
                    </li>
                  )}
                  {budget && (
                    <li className="conversation-pill tabular-nums">
                      {budget.capUsd === null
                        ? `${money(budget.spentUsd)} today`
                        : `${money(budget.spentUsd)} of ${money(budget.capUsd)} today`}
                    </li>
                  )}
                </ul>
                <ThreadWorkButton id={id} answering={answering} />
                <WorkItemCards items={data.workItems} />
              </header>
            )}
            <ol className="conversation-messages" aria-label="Messages">
              {data.messages.map((message) => (
                <li key={message.id}>
                  {message.id === newLine && (
                    <p className="conversation-new-line">
                      New<span className="sr-only"> messages from here</span>
                    </p>
                  )}
                  <MessageRow
                    conversation={id}
                    done={done}
                    message={message}
                    home={slug === null}
                    onDraft={(offer) =>
                      setDraft({
                        ...(offer
                          ? {
                              title: offer.title,
                              request: offer.summary,
                              repo: offer.repository,
                            }
                          : {
                              title: data.conversation.title,
                              request: message.body,
                              repo: null,
                            }),
                        // Large scope: the Foreman asks for a Spec (#180).
                        spec: offer?.spec ?? false,
                        // At Home, made in the answering Foreman's factory;
                        // a linked offer names each item's factory (#148).
                        ...(offer?.waiting?.length && offer.factory
                          ? { factory: offer.factory }
                          : slug === null &&
                            message.factory && { factory: message.factory }),
                        ...(offer?.waiting?.length && {
                          linked: offer.waiting.map((e) => ({
                            title: e.title,
                            request: e.summary,
                            repo: e.repository,
                            spec: e.spec ?? false,
                            ...(e.factory && { factory: e.factory }),
                            ...(e.waitsFor && { waitsFor: e.waitsFor }),
                          })),
                        }),
                      })
                    }
                  />
                </li>
              ))}
            </ol>
            {draft && (
              <DraftCard
                key={`${draft.title}\n${draft.request}`}
                id={id}
                slug={draft.factory ?? slug ?? ""}
                draft={draft}
                onDone={() => setDraft(null)}
              />
            )}
            {streaming && (
              <StreamingRow
                streaming={streaming}
                factory={
                  data.turns.find((t) => t.id === streaming.turnId)?.factory ??
                  slug ??
                  ""
                }
                home={slug === null}
              />
            )}
            {waiting && !streaming && !phone && (
              <p className="conversation-thinking" role="status">
                <ForemanFace
                  factory={
                    data.turns.find(
                      (t) => t.status === "running" || t.status === "queued",
                    )?.factory ??
                    slug ??
                    null
                  }
                  home={slug === null}
                />
                Foreman is thinking
                <span className="thinking-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </p>
            )}
          </>
        )}
      </div>
      <div ref={foot} className="thread-foot">
        {phone && <NewBelow shown={bottom.newBelow} onJump={bottom.jump} />}
        {phone && data && <ThreadWorkButton id={id} answering={answering} />}
        {phone && data && (
          <ForemanStatusCard
            turns={data.turns}
            delta={streaming}
            last={last}
            stopAccepted={stopAccepted}
            home={slug === null}
          />
        )}
        {data && (
          <ReplyComposer
            id={id}
            slug={slug}
            answering={answering}
            onSent={() => phone && bottom.jump(false)}
            onStopped={setStopped}
          />
        )}
      </div>
      <DeleteConversationsDialog
        open={deleting}
        scope={{ id }}
        onOpenChange={setDeleting}
        onDeleted={close}
      />
    </aside>
  );
}

/**
 * Make a Work Item from this thread (#180): posts /work, and the Foreman
 * drafts one from the whole thread as an offer to edit and confirm. Typing
 * /work in the reply box does the same.
 */
function ThreadWorkButton({
  id,
  answering,
}: {
  id: number;
  answering: boolean;
}) {
  const client = useQueryClient();
  const work = useMutation({
    mutationFn: () => replyInConversation(id, "/work"),
    onSettled: () =>
      void client.invalidateQueries({ queryKey: ["conversation", id] }),
  });
  // A small chip over a phone's composer (#43).
  const phone = usePhone();
  const keyboard = useKeyboardOpen();
  const chip = workChip({
    answering,
    pending: work.isPending,
    keyboardOpen: phone && keyboard,
  });
  if (chip === "hidden") return null;
  return (
    <div className="thread-work">
      <button
        type="button"
        className={phone ? "phone-chip" : "ghost offer-button"}
        disabled={chip === "disabled"}
        aria-label={phone ? "Make a Work Item from this thread" : undefined}
        title="The Foreman drafts a Work Item from the whole thread, for you to edit and confirm. Or type /work in the reply."
        onClick={() => work.mutate()}
      >
        <Icon name="plus" className="size-icon-sm" />
        {phone ? "Work Item" : "Make a Work Item from this thread"}
      </button>
      {work.error && (
        <p className="form-error" role="alert">
          {work.error.message}
        </p>
      )}
    </div>
  );
}

/**
 * The Work Item a Foreman's answer offers (#145), if it offers one; with
 * the Linked Work Items it is offered with, each with what it waits for (#148, #46).
 */
type OfferEntry = {
  title: string;
  factory?: string;
  repository: string | null;
  summary: string;
  spec?: boolean;
};
type Offer = OfferEntry & {
  waiting?: (OfferEntry & { waitsFor?: number[] })[];
};
const offerOf = (meta: unknown): Offer | undefined => {
  const offer = (meta as { offer?: Offer } | null)?.offer;
  return offer && typeof offer.title === "string" ? offer : undefined;
};

function MessageRow({
  conversation,
  done,
  message,
  home = false,
  onDraft,
}: {
  conversation: number;
  /** The offered actions already done, as doneActions() names them. */
  done: ReadonlySet<string>;
  message: ConversationMessageDto;
  /** At Home each Foreman wears its factory's colour (#147). */
  home?: boolean;
  /** Draft a Work Item from this answer: from its offer, or from its text. */
  onDraft: (offer: Offer | undefined) => void;
}) {
  // Before any return: hooks run in the same order every render.
  const phone = usePhone();
  const color = useFactoryColor(
    home && message.author === "foreman" ? message.factory : null,
  );
  if (message.author === "nakara") {
    const report = reportOf(message.meta);
    if (report) return <ReportCard report={report} />;
    // A command's answer from data (#181): Markdown, no Foreman.
    if ((message.meta as { command?: string } | null)?.command)
      return (
        <section className="command-answer" aria-label="Nakara's answer">
          <MarkdownText text={message.body} />
          <Time at={message.createdAt} />
        </section>
      );
    // An Automation started this Conversation (#151): what fired, then its data.
    if ((message.meta as { automation?: boolean } | null)?.automation) {
      const [first, ...rest] = message.body.split("\n");
      return (
        <div className="automation-fired">
          <p className="event-line">
            <Icon name="workflow" className="size-icon-sm shrink-0" />
            <span className="min-w-0">{first}</span>
            <Time at={message.createdAt} />
          </p>
          {rest.join("\n").trim() && (
            <details className="automation-fired-details">
              <summary>What fired</summary>
              <p className="break-words whitespace-pre-wrap">
                {rest.join("\n").trim()}
              </p>
            </details>
          )}
        </div>
      );
    }
    const made = (message.meta as { workItem?: number } | null)?.workItem;
    const acted = Boolean(
      (message.meta as { action?: unknown } | null)?.action,
    );
    return (
      <p className="event-line">
        <Icon
          name={made || acted ? "circle-check" : "info"}
          className="size-icon-sm shrink-0"
        />
        <span className="min-w-0">
          {message.body}
          {made && (
            <>
              {" · "}
              <Link
                to="/items/$itemId"
                params={{ itemId: String(made) }}
                className="font-semibold text-accent hover:underline"
              >
                Open
              </Link>
            </>
          )}
        </span>
        <Time at={message.createdAt} />
      </p>
    );
  }
  const foreman = message.author === "foreman";
  if (phone && !foreman)
    return (
      <OperatorBubble
        via={viaOf(message.meta)}
        at={message.createdAt}
        after={<MessageFiles files={message.files} />}
      >
        {message.body && (
          <p className="whitespace-pre-wrap">
            <RefText text={message.body} />
          </p>
        )}
      </OperatorBubble>
    );
  const tools = foreman ? toolsOf(message.meta) : [];
  const unread = foreman ? connectorProblems(message.meta) : [];
  const offer = foreman ? offerOf(message.meta) : undefined;
  const actions = foreman ? actionsOf(message.meta) : [];
  return (
    <article className="message" data-author={message.author}>
      {!phone && (
        <span aria-hidden="true">
          {foreman ? (
            <span
              className={`message-avatar ${color ? "" : AGENT_TILE.FOREMAN}`}
              style={color ? { backgroundColor: color } : undefined}
            >
              F
            </span>
          ) : (
            <span className="message-avatar message-avatar-you">OP</span>
          )}
        </span>
      )}
      <div className="message-body">
        <p className="message-meta">
          <span className="message-name">{foreman ? "Foreman" : "You"}</span>
          {foreman && message.factory && (home || !phone) && (
            <span className="message-tag">#{message.factory}</span>
          )}
          {!foreman && viaOf(message.meta) && (
            <span className="message-tag">via {viaOf(message.meta)}</span>
          )}
          {(message.meta as { stopped?: boolean } | null)?.stopped && (
            <span className="message-tag">Stopped by you</span>
          )}
          <Time at={message.createdAt} />
          {foreman && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                className="message-more"
                aria-label="More for this answer"
                title="More for this answer"
              >
                <Icon name="ellipsis" className="size-icon-sm" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" className="menu">
                  <DropdownMenu.Item
                    className="menu-item"
                    onSelect={() => onDraft(offer)}
                  >
                    {offer?.waiting?.length
                      ? "Make them Work Items"
                      : "Make it a Work Item"}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </p>
        <div className="message-text">
          {foreman ? (
            <MarkdownText text={message.body} />
          ) : (
            message.body && (
              <p className="whitespace-pre-wrap">
                <RefText text={message.body} />
              </p>
            )
          )}
        </div>
        <MessageFiles files={message.files} />
        {phone && tools.length > 0 && (
          <p className="tools-line">Used {toolsLine(tools)}</p>
        )}
        {!phone && tools.length > 0 && (
          <ul className="tool-chips" aria-label="Tools used">
            {tools.map((tool) => (
              <li key={tool.label} className="tool-chip">
                {tool.label}
                {tool.count > 1 && ` ×${tool.count}`}
              </li>
            ))}
          </ul>
        )}
        {unread.length > 0 && (
          <ul className="connector-problems text-meta text-muted">
            {unread.map((c) => (
              <li key={c.connector}>
                Could not read {c.connector}: {c.error}
              </li>
            ))}
          </ul>
        )}
        {actions.length > 0 && (
          <OfferedActions
            conversation={conversation}
            message={message.id}
            actions={actions}
            done={done}
          />
        )}
        {offer && (
          <button
            type="button"
            className="ghost offer-button"
            onClick={() => onDraft(offer)}
          >
            <Icon name="plus" className="size-icon-sm" />
            {offer.waiting?.length
              ? `Make them Work Items (${offer.waiting.length + 1}, linked)`
              : "Make it a Work Item"}
          </button>
        )}
      </div>
    </article>
  );
}

/**
 * A Work Item drafted from a Conversation: the Operator sets its title,
 * repository, Spec and request, then creates it or discards the draft,
 * which was never stored.
 */
function DraftCard({
  id,
  slug,
  draft,
  onDone,
}: {
  id: number;
  slug: string;
  draft: WorkItemDraft;
  onDone: () => void;
}) {
  const heading = useId();
  // Bring the new draft into view, above the sticky reply box.
  const card = useRef<HTMLFormElement>(null);
  useEffect(() => {
    card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);
  const [value, setValue] = useState(draft);
  const linked = value.linked ?? [];
  const titles = [value.title, ...linked.map((next) => next.title)];
  const { data: options } = useQuery(newWorkQuery(slug));
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: () => makeWorkItem(id, value),
    onSuccess: () => {
      onDone();
      void client.invalidateQueries({ queryKey: ["conversation", id] });
      void client.invalidateQueries({ queryKey: ["conversations"] });
      void client.invalidateQueries({ queryKey: ["items"] });
    },
  });
  const set = (patch: Partial<WorkItemDraft>) => {
    setValue((v) => ({ ...v, ...patch }));
    if (create.error) create.reset();
  };
  // The offer's repository stays a choice even before the options load.
  const repositories = [
    ...new Set([
      ...(options?.repositories ?? []),
      ...(value.repo ? [value.repo] : []),
    ]),
  ];
  return (
    <form
      ref={card}
      className="draft-card"
      aria-labelledby={heading}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!create.isPending) create.mutate();
      }}
    >
      <h2 id={heading} className="draft-heading">
        {linked.length ? "Draft Linked Work Items" : "Draft Work Item"}
      </h2>
      {linked.length > 0 && (
        <p className="draft-order">
          <span className="draft-chip">1 · Starts at once</span>
          {value.factory && <span>in #{value.factory}</span>}
        </p>
      )}
      <label className="draft-field">
        <span>Title</span>
        <input
          className="input"
          value={value.title}
          maxLength={200}
          required
          onChange={(event) => set({ title: event.target.value })}
        />
      </label>
      <label className="draft-field">
        <span>Repository</span>
        <select
          className="input"
          value={value.repo ?? ""}
          onChange={(event) => set({ repo: event.target.value || null })}
        >
          <option value="">Let triage decide</option>
          {repositories.map((repo) => (
            <option key={repo} value={repo}>
              {repo}
            </option>
          ))}
        </select>
      </label>
      {options?.specRule === "when_asked" ? (
        <label className="draft-check">
          <input
            type="checkbox"
            checked={value.spec}
            onChange={(event) => set({ spec: event.target.checked })}
          />
          Write a Spec first
        </label>
      ) : (
        options && (
          <p className="text-caption text-muted">
            {options.specRule === "always"
              ? "This factory writes a Spec before code for every Work Item."
              : "This factory never writes a Spec first."}
          </p>
        )
      )}
      <label className="draft-field">
        <span>Request</span>
        <textarea
          className="input"
          rows={5}
          value={value.request}
          required
          onChange={(event) => set({ request: event.target.value })}
        />
      </label>
      {linked.length > 0 && (
        <ol className="draft-linked" aria-label="The other Work Items">
          {linked.map((next, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: The list is the offer's fixed order; titles may repeat.
            <li key={index} className="draft-linked-item">
              <span className="draft-linked-title">
                {index + 2} · {next.title}
              </span>
              <span className="draft-linked-meta">
                {next.factory && <>#{next.factory} · </>}
                {next.repo ?? "triage picks the repository"}
              </span>
              <span className="draft-linked-meta">
                {waitsText(waitsOf(index + 2, next), titles)}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="text-caption text-muted">{draftNote(linked)}</p>
      {create.error && (
        <p className="form-error" role="alert">
          {create.error.message}
        </p>
      )}
      <div className="draft-actions">
        <button type="button" className="ghost" onClick={onDone}>
          Discard
        </button>
        <button
          type="submit"
          className="primary"
          disabled={
            create.isPending || !value.title.trim() || !value.request.trim()
          }
        >
          {linked.length === 0
            ? "Create Work Item"
            : linked.length === 1
              ? "Create both"
              : `Create all ${linked.length + 1}`}
        </button>
      </div>
    </form>
  );
}

/** What the Foreman is writing now, growing as it streams, with a cursor. */
function StreamingRow({
  streaming,
  factory,
  home = false,
}: {
  streaming: ConversationDeltaDto;
  factory: string;
  home?: boolean;
}) {
  const color = useFactoryColor(home ? factory : null);
  const phone = usePhone();
  // A phone's status card names the tools until there is text (#43).
  if (phone && !streaming.text) return null;
  return (
    <article
      className="message"
      data-author="foreman"
      aria-label="Foreman is writing"
      aria-busy
    >
      {!phone && (
        <span aria-hidden="true">
          <span
            className={`message-avatar ${color ? "" : AGENT_TILE.FOREMAN}`}
            style={color ? { backgroundColor: color } : undefined}
          >
            F
          </span>
        </span>
      )}
      <div className="message-body">
        <p className="message-meta">
          <span className="message-name">Foreman</span>
          {(home || !phone) && <span className="message-tag">#{factory}</span>}
        </p>
        <div className="message-streaming">
          <div className="message-text">
            {streaming.text ? (
              <MarkdownText text={streaming.text} streaming />
            ) : null}
          </div>
          <span className="stream-cursor" aria-hidden="true" />
        </div>
        {!phone && streaming.tools.length > 0 && (
          <ul className="tool-chips" aria-label="Tools used">
            {streaming.tools.map((tool) => (
              <li key={tool} className="tool-chip">
                {toolLabel(tool)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

function ReplyComposer({
  id,
  slug,
  answering,
  onSent,
  onStopped,
}: {
  id: number;
  slug: string | null;
  /** A turn is answering: the send button stops it. */
  answering: boolean;
  onSent: () => void;
  /** Stop was accepted for these turns. */
  onStopped: (turns: number[]) => void;
}) {
  const field = useId();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const mention = useFactoryMention({ text, setText, input });
  const attachments = useAttachments();
  const phone = usePhone();
  const tall = useComposerTall(phone, text, input);
  const client = useQueryClient();
  const reply = useMutation({
    mutationFn: (message: string) =>
      replyInConversation(id, message, attachments.ids),
    onSuccess: () => {
      setText("");
      attachments.clear();
      onSent();
      void client.invalidateQueries({ queryKey: ["conversation", id] });
    },
  });
  const stop = useMutation({
    mutationFn: () => stopConversation(id),
    onSuccess: ({ turns }) => onStopped(turns),
    onSettled: () =>
      void client.invalidateQueries({ queryKey: ["conversation", id] }),
  });
  const value = text.trim();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (attachments.canSend(text) && !reply.isPending) reply.mutate(value);
  };
  return (
    <form
      className="thread-composer conversation-reply"
      data-tall={tall || undefined}
      // As in the list's composer: a tap on a button keeps the field's focus
      // and the keyboard, so nothing moves under the finger.
      onMouseDown={(event) => {
        if (phone && !(event.target as Element).closest("textarea"))
          event.preventDefault();
      }}
      {...attachments.dropProps}
      onSubmit={submit}
      onChange={() => reply.error && reply.reset()}
    >
      <label htmlFor={field} className="sr-only">
        {slug === null ? "Reply in Home" : `Reply to the Foreman of #${slug}`}
      </label>
      {mention.list}
      <ComposerFiles attachments={attachments} />
      <textarea
        onPaste={attachments.onPaste}
        ref={input}
        id={field}
        rows={phone ? 1 : 2}
        className="thread-composer-input"
        placeholder={
          slug === null
            ? phone
              ? "Reply, or @mention a Foreman"
              : "Reply, @mention a Foreman, or /work…"
            : phone
              ? "Reply to the Foreman"
              : "Reply, or /work to make it a Work Item…"
        }
        value={text}
        {...mention.comboboxProps}
        onChange={(event) => {
          setText(event.target.value);
          mention.track(event.target.value, event.target.selectionStart);
        }}
        onSelect={(event) =>
          mention.track(
            event.currentTarget.value,
            event.currentTarget.selectionStart,
          )
        }
        onBlur={mention.close}
        onKeyDown={(event) => {
          if (mention.onKeyDown(event)) return;
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="thread-composer-bar">
        <AttachButton attachments={attachments} />
        <span className="thread-composer-hint">Read-only · Enter to send</span>
        {answering ? (
          <button
            type="button"
            className="thread-send thread-stop"
            aria-label="Stop the answer"
            title="Stop the answer"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            <Icon name="square" className="size-icon-sm" />
          </button>
        ) : (
          <button
            type="submit"
            className="thread-send"
            aria-label="Send reply"
            title="Send reply"
            disabled={!attachments.canSend(text) || reply.isPending}
          >
            <Icon
              name="send"
              className={phone ? "size-icon-rail" : "size-icon"}
            />
          </button>
        )}
      </div>
      {(reply.error ?? stop.error) && (
        <p className="form-error" role="alert">
          {(reply.error ?? stop.error)?.message}
        </p>
      )}
    </form>
  );
}
