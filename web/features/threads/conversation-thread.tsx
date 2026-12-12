import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  ConversationDeltaDto,
  ConversationDetailDto,
  ConversationMessageDto,
  ConversationSummaryDto,
} from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import { serverUrl } from "../../app/runtime";
import {
  conversationQuery,
  replyInConversation,
  stopConversation,
} from "../../lib/api";
import { relativeTime, timeOfDay } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { MarkdownText } from "../../ui/markdown";
import { money } from "../item/item-cards";

export const conversationPostId = (id: number) => `conversation-${id}`;

const replies = (n: number) => `${n} ${n === 1 ? "reply" : "replies"}`;

/** A Foreman's face; the factory's slug names whose Foreman it is. */
function ForemanFace({ factory }: { factory: string | null }) {
  return (
    <span
      className={`agent-avatar ${AGENT_TILE.FOREMAN}`}
      title={factory ? `Foreman of #${factory}` : "Foreman"}
      aria-hidden="true"
    >
      F
    </span>
  );
}

/** A Conversation in the Threads feed, beside the Work Item posts. */
export function ConversationPost({
  slug,
  conversation,
  selected,
  now,
}: {
  slug: string;
  conversation: ConversationSummaryDto;
  selected: boolean;
  now: number;
}) {
  const last = conversation.lastMessage;
  return (
    <article
      id={conversationPostId(conversation.id)}
      className="thread-post thread-post-conversation"
      data-selected={selected || undefined}
    >
      <span className="thread-avatar thread-avatar-you" aria-hidden="true">
        OP
      </span>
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
          <Link
            to="/f/$slug/threads"
            params={{ slug }}
            search={{ conversation: conversation.id }}
            resetScroll={false}
            aria-current={selected ? "page" : undefined}
          >
            {conversation.title}
          </Link>
        </h3>
        <ul className="thread-tags" aria-label="Kind">
          <li className="thread-tag">
            <Icon name="message-square" className="size-icon-sm" />
            Conversation · read-only
          </li>
        </ul>
        {conversation.replyCount > 0 && (
          <p className="thread-replies">
            {conversation.foremen.length > 0 && (
              <span className="thread-repliers">
                {conversation.foremen.map((factory) => (
                  <ForemanFace key={factory} factory={factory} />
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

/** A tool's name as a chip reads it: `mcp__nakara__list_work_items` → `list work items`. */
export const toolLabel = (tool: string) =>
  tool
    .replace(/^mcp__.+?__/, "")
    .replace(/_/g, " ")
    .toLowerCase();

/** The tools an answer used, from its meta, most used first. */
export function toolsOf(meta: unknown): { label: string; count: number }[] {
  const tools = (meta as { tools?: unknown } | null)?.tools;
  if (!tools || typeof tools !== "object") return [];
  return Object.entries(tools as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([tool, count]) => ({ label: toolLabel(tool), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/**
 * New messages of an open Conversation over its SSE stream, added to the
 * cached detail as they land. EventSource reconnects on its own with
 * Last-Event-ID, so the server resumes after the last message it sent.
 */
function useConversationStream(
  id: number,
  after: number | undefined,
  onDelta: (delta: ConversationDeltaDto | null) => void,
) {
  const client = useQueryClient();
  const ready = after !== undefined;
  const deltaTo = useRef(onDelta);
  deltaTo.current = onDelta;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stream starts once per Conversation, from the first loaded cursor; later messages arrive through it.
  useEffect(() => {
    if (!ready) return;
    const source = new EventSource(
      serverUrl(`/api/conversations/${id}/events?after=${after}`),
    );
    // Turns whose answer (or notice) has arrived: a late delta of theirs is stale.
    const ended = new Set<number>();
    source.addEventListener("conversation_delta", (event) => {
      let delta: ConversationDeltaDto;
      try {
        delta = JSON.parse((event as MessageEvent<string>).data);
      } catch {
        return;
      }
      if (!ended.has(delta.turnId)) deltaTo.current(delta);
    });
    source.addEventListener("conversation_message", (event) => {
      let message: ConversationMessageDto;
      try {
        message = JSON.parse((event as MessageEvent<string>).data);
      } catch {
        return;
      }
      client.setQueryData<ConversationDetailDto>(
        conversationQuery(id).queryKey,
        (detail) =>
          detail && !detail.messages.some((m) => m.id === message.id)
            ? { ...detail, messages: [...detail.messages, message] }
            : detail,
      );
      // The turn behind an answer has ended: what streamed gives way to it,
      // and its status and the spend move.
      if (message.author !== "operator") {
        const turn =
          message.runId ?? (message.meta as { turn?: number } | null)?.turn;
        if (typeof turn === "number") ended.add(turn);
        deltaTo.current(null);
        void client.invalidateQueries({ queryKey: ["conversation", id] });
      }
      void client.invalidateQueries({ queryKey: ["conversations"] });
    });
    return () => source.close();
  }, [id, ready, client]);
}

/** A Conversation beside the feed: its messages, the Foreman's answers and a reply box. */
export function ConversationPanel({ slug, id }: { slug: string; id: number }) {
  const { data, error } = useQuery(conversationQuery(id));
  const [streaming, setStreaming] = useState<ConversationDeltaDto | null>(null);
  useConversationStream(
    id,
    data?.messages.at(-1)?.id ?? (data ? 0 : undefined),
    setStreaming,
  );
  const navigate = useNavigate();
  const close = () =>
    void navigate({
      to: "/f/$slug/threads",
      params: { slug },
      search: {},
      resetScroll: false,
    });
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
  return (
    <aside
      className="thread-panel"
      aria-label={`Conversation #${id}`}
      onKeyDown={onKeyDown}
    >
      <div className="thread-panel-bar">
        <Link
          className="thread-back"
          to="/f/$slug/threads"
          params={{ slug }}
          search={{}}
          resetScroll={false}
        >
          <Icon name="arrow-left" className="size-icon" />
          Threads
        </Link>
        <span className="thread-panel-label">
          #{slug}{" "}
          <span className="text-muted">· conversation with the Foreman</span>
        </span>
        <Link
          className="channel-icon thread-close"
          to="/f/$slug/threads"
          params={{ slug }}
          search={{}}
          resetScroll={false}
          aria-label="Close thread"
          title="Close thread"
        >
          <Icon name="x" className="size-icon-rail" />
        </Link>
      </div>
      <div className="thread-panel-body conversation-thread">
        {!data ? (
          <p className="text-meta text-muted" role="status">
            {error ? error.message : "Loading…"}
          </p>
        ) : (
          <>
            <header className="conversation-head">
              <h1 className="conversation-title">{data.conversation.title}</h1>
              <ul className="conversation-pills" aria-label="About">
                <li className="conversation-pill">
                  <Icon name="eye" className="size-icon-sm" />
                  Read-only
                </li>
                {budget && (
                  <li className="conversation-pill tabular-nums">
                    {budget.capUsd === null
                      ? `${money(budget.spentUsd)} today`
                      : `${money(budget.spentUsd)} of ${money(budget.capUsd)} today`}
                  </li>
                )}
              </ul>
            </header>
            <ol className="conversation-messages" aria-label="Messages">
              {data.messages.map((message) => (
                <li key={message.id}>
                  <MessageRow message={message} />
                </li>
              ))}
            </ol>
            {streaming && (
              <StreamingRow
                streaming={streaming}
                factory={data.answering[0] ?? slug}
              />
            )}
            {waiting && !streaming && (
              <p className="conversation-thinking" role="status">
                <ForemanFace factory={data.answering[0] ?? slug} />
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
      {data && <ReplyComposer id={id} slug={slug} answering={answering} />}
    </aside>
  );
}

function MessageRow({ message }: { message: ConversationMessageDto }) {
  if (message.author === "nakara")
    return (
      <p className="event-line">
        <Icon name="info" className="size-icon-sm shrink-0" />
        <span className="min-w-0">{message.body}</span>
        <Time at={message.createdAt} />
      </p>
    );
  const foreman = message.author === "foreman";
  const tools = foreman ? toolsOf(message.meta) : [];
  return (
    <article className="message">
      <span aria-hidden="true">
        {foreman ? (
          <span className={`message-avatar ${AGENT_TILE.FOREMAN}`}>F</span>
        ) : (
          <span className="message-avatar message-avatar-you">OP</span>
        )}
      </span>
      <div className="message-body">
        <p className="message-meta">
          <span className="message-name">{foreman ? "Foreman" : "You"}</span>
          {foreman && message.factory && (
            <span className="message-tag">#{message.factory}</span>
          )}
          {(message.meta as { stopped?: boolean } | null)?.stopped && (
            <span className="message-tag">Stopped by you</span>
          )}
          <Time at={message.createdAt} />
        </p>
        <div className="message-text">
          {foreman ? (
            <MarkdownText text={message.body} />
          ) : (
            <p className="whitespace-pre-wrap">{message.body}</p>
          )}
        </div>
        {tools.length > 0 && (
          <ul className="tool-chips" aria-label="Tools used">
            {tools.map((tool) => (
              <li key={tool.label} className="tool-chip">
                {tool.label}
                {tool.count > 1 && ` ×${tool.count}`}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
}

const Time = ({ at }: { at: string }): ReactNode => (
  <time className="message-time" dateTime={at} title={at}>
    {timeOfDay(at)}
  </time>
);

/** What the Foreman is writing now, growing as it streams, with a cursor. */
function StreamingRow({
  streaming,
  factory,
}: {
  streaming: ConversationDeltaDto;
  factory: string;
}) {
  return (
    <article className="message" aria-label="Foreman is writing" aria-busy>
      <span aria-hidden="true">
        <span className={`message-avatar ${AGENT_TILE.FOREMAN}`}>F</span>
      </span>
      <div className="message-body">
        <p className="message-meta">
          <span className="message-name">Foreman</span>
          <span className="message-tag">#{factory}</span>
        </p>
        <div className="message-streaming">
          <div className="message-text">
            {streaming.text ? <MarkdownText text={streaming.text} /> : null}
          </div>
          <span className="stream-cursor" aria-hidden="true" />
        </div>
        {streaming.tools.length > 0 && (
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
}: {
  id: number;
  slug: string;
  /** A turn is answering: the send button stops it. */
  answering: boolean;
}) {
  const field = useId();
  const [text, setText] = useState("");
  const client = useQueryClient();
  const reply = useMutation({
    mutationFn: (message: string) => replyInConversation(id, message),
    onSuccess: () => {
      setText("");
      void client.invalidateQueries({ queryKey: ["conversation", id] });
    },
  });
  const stop = useMutation({
    mutationFn: () => stopConversation(id),
    onSettled: () =>
      void client.invalidateQueries({ queryKey: ["conversation", id] }),
  });
  const value = text.trim();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (value && !reply.isPending) reply.mutate(value);
  };
  return (
    <form
      className="thread-composer conversation-reply"
      onSubmit={submit}
      onChange={() => reply.error && reply.reset()}
    >
      <label htmlFor={field} className="sr-only">
        Reply to the Foreman of #{slug}
      </label>
      <textarea
        id={field}
        rows={2}
        className="thread-composer-input"
        placeholder="Reply…"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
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
            disabled={!value || reply.isPending}
          >
            <Icon name="send" className="size-icon" />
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
