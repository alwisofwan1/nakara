import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ResizeHandle, THREAD_PANEL } from "../../ui/resize-handle";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  ConversationSummaryDto,
  ItemViewDto,
  Stage,
  ThreadItemDto,
  Tone,
} from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import {
  activityQuery,
  conversationsQuery,
  createWork,
  itemQuery,
  type NewWork,
  newWorkQuery,
  startConversation,
} from "../../lib/api";
import { dayLabel, relativeTime, timeOfDay } from "../../lib/format";
import { EmptyState } from "../../ui/empty-state";
import { Icon } from "../../ui/icons";
import { Segmented } from "../../ui/segmented";
import { TONE, TONE_FILL } from "../../ui/tone";
import { useNow } from "../item/item-cards";
import { ItemView } from "../item/item-view";
import { NewWorkDialog } from "../new-work/newWork";
import {
  ConversationPanel,
  ConversationPost,
  conversationPostId,
} from "./conversation-thread";
import { useFactoryMention } from "./factory-mention";

const INTAKE: Record<ItemViewDto["source"], string> = {
  github: "GitHub",
  telegram: "Telegram",
  slack: "Slack",
  schedule: "Schedule",
  manual: "Manual",
  conversation: "Conversation",
};
export const STAGE: Record<Stage, { label: string; tone: Tone }> = {
  intake: { label: "Intake", tone: "muted" },
  triage: { label: "Triage", tone: "muted" },
  planning: { label: "Planning", tone: "accent" },
  building: { label: "Building", tone: "building" },
  reviewing: { label: "Reviewing", tone: "reviewing" },
  handoff: { label: "Handoff", tone: "handoff" },
  complete: { label: "Complete", tone: "muted" },
  cancelled: { label: "Cancelled", tone: "muted" },
};
const NEEDS_YOU_TONE: Record<ItemViewDto["needsYou"]["kind"], Tone> = {
  spec: "attention",
  question: "attention",
  pr: "handoff",
  failed: "bad",
  none: "muted",
};

const initials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || "?";

/** A work item's title from the composer's text: its first line. */
const titleOf = (text: string) =>
  (text.split("\n").find((line) => line.trim()) ?? "")
    .replace(/^#+\s*/, "")
    .trim()
    .slice(0, 200);

const postId = (id: number) => `thread-${id}`;

type Filter = "all" | "items" | "conversations";
type Entry =
  | { kind: "item"; at: string; key: string; item: ThreadItemDto }
  | {
      kind: "conversation";
      at: string;
      key: string;
      conversation: ConversationSummaryDto;
    };

/** The feed's posts, oldest first: work items and Conversations by when they began. */
export function feedEntries(
  items: readonly ThreadItemDto[],
  conversations: readonly ConversationSummaryDto[],
  filter: Filter,
): Entry[] {
  const entries: Entry[] = [
    ...(filter === "conversations" ? [] : items).map(
      (item): Entry => ({
        kind: "item",
        at: item.thread.createdAt,
        key: postId(item.id),
        item,
      }),
    ),
    ...(filter === "items" ? [] : conversations).map(
      (conversation): Entry => ({
        kind: "conversation",
        at: conversation.createdAt,
        key: conversationPostId(conversation.id),
        conversation,
      }),
    ),
  ];
  return entries.sort(
    (a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key),
  );
}

/** A request's first line without its Markdown marks, for the post. */
export const plainLine = (line: string) =>
  line
    .replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/, "")
    .replace(/(\*\*|__|\*|_|`)(.+?)\1/g, "$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

/**
 * A factory's Threads: one post per work item or Conversation, oldest first
 * by day, a filter above them, the composer under them, and the selected one
 * in a panel beside the feed.
 */
export function Threads({
  slug,
  selected,
  selectedConversation,
}: {
  slug: string;
  selected: number | undefined;
  selectedConversation?: number | undefined;
}) {
  const { data, error } = useQuery(activityQuery(slug));
  const talks = useQuery(conversationsQuery(slug)).data?.conversations;
  // New work from this page is requested in the Operator's name.
  const operator = useQuery(newWorkQuery(slug)).data?.defaults.requester;
  const now = useNow(60_000);
  const [filter, setFilter] = useState<Filter>("all");
  const allItems = data?.items ?? [];
  const allTalks = talks ?? [];
  const entries = feedEntries(allItems, allTalks, filter);
  const days: { label: string; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.at, now);
    const day = days.at(-1);
    if (day?.label === label) day.entries.push(entry);
    else days.push({ label, entries: [entry] });
  }
  const anchor =
    selected !== undefined
      ? postId(selected)
      : selectedConversation !== undefined
        ? conversationPostId(selectedConversation)
        : undefined;

  // The newest post sits by the composer; a selected one is brought into
  // view. The router puts a newly rendered page at the top, a redirect
  // twice, so this runs again once it has.
  const router = useRouter();
  const placed = useRef(false);
  const loaded = data !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again whenever the posts change (data, talks), as well as on a new selection.
  useEffect(() => {
    if (!loaded) return;
    const place = () => {
      if (anchor !== undefined)
        document.getElementById(anchor)?.scrollIntoView({ block: "nearest" });
      else if (!placed.current || window.scrollY === 0)
        window.scrollTo({ top: document.documentElement.scrollHeight });
      placed.current = true;
    };
    const frame = requestAnimationFrame(place);
    const stop = router.subscribe("onRendered", () =>
      requestAnimationFrame(place),
    );
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [loaded, data, talks, anchor, router]);
  // Closing the panel puts focus back on the post it showed.
  const shown = useRef(anchor);
  useEffect(() => {
    const closed = shown.current;
    shown.current = anchor;
    if (closed !== undefined && anchor === undefined)
      document
        .querySelector<HTMLElement>(`#${closed} .thread-title a`)
        ?.focus();
  }, [anchor]);

  const empty: Record<Filter, { title: string; text: string }> = {
    all: {
      title: "No threads yet",
      text: "Ask the Foreman or describe new work below; it starts a thread.",
    },
    items: {
      title: "No work items yet",
      text: "Switch the composer to New work, and the factory starts it as a thread.",
    },
    conversations: {
      title: "No conversations yet",
      text: "Ask the Foreman below: it answers from the factory and its code, read-only.",
    },
  };

  return (
    <div className="threads" data-selected={anchor ? "" : undefined}>
      <section className="thread-column" aria-labelledby={`${slug}-threads`}>
        <h1 id={`${slug}-threads`} className="sr-only">
          Threads
        </h1>
        {loaded && (allItems.length > 0 || allTalks.length > 0) && (
          <div className="thread-filter">
            <Segmented<Filter>
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                ["all", "All", allItems.length + allTalks.length],
                ["items", "Work Items", allItems.length],
                ["conversations", "Conversations", allTalks.length],
              ].map(([value, label, count]) => ({
                value: value as Filter,
                name: `${label}, ${count}`,
                label: (
                  <>
                    {label}
                    <span className="segmented-count">{count}</span>
                  </>
                ),
              }))}
            />
          </div>
        )}
        <div className="thread-feed">
          {!data && (
            <p className="text-meta text-muted" role="status">
              {error ? error.message : "Loading threads…"}
            </p>
          )}
          {data && entries.length === 0 && (
            <EmptyState icon="message-square" title={empty[filter].title}>
              {empty[filter].text}
            </EmptyState>
          )}
          {days.map((day) => (
            <section
              key={day.label}
              className="thread-day"
              aria-label={day.label}
            >
              <h2 className="thread-day-label">
                <span>{day.label}</span>
              </h2>
              {day.entries.map((entry) =>
                entry.kind === "item" ? (
                  <Post
                    key={entry.key}
                    slug={slug}
                    item={entry.item}
                    selected={entry.item.id === selected}
                    you={(poster) => poster === "You" || poster === operator}
                    now={now}
                  />
                ) : (
                  <ConversationPost
                    key={entry.key}
                    slug={slug}
                    conversation={entry.conversation}
                    selected={entry.conversation.id === selectedConversation}
                    now={now}
                  />
                ),
              )}
            </section>
          ))}
        </div>
        <ThreadComposer slug={slug} />
      </section>
      {selected !== undefined ? (
        <ThreadPanel slug={slug} id={selected} />
      ) : (
        selectedConversation !== undefined && (
          <ConversationPanel
            key={selectedConversation}
            slug={slug}
            id={selectedConversation}
          />
        )
      )}
    </div>
  );
}

function PosterAvatar({ item, you }: { item: ThreadItemDto; you: boolean }) {
  if (item.source === "schedule")
    return (
      <span className="thread-avatar thread-avatar-clock" aria-hidden="true">
        <Icon name="clock" className="size-icon-rail" />
      </span>
    );
  return (
    <span
      className={you ? "thread-avatar thread-avatar-you" : "thread-avatar"}
      aria-hidden="true"
    >
      {you ? "OP" : initials(item.thread.poster)}
    </span>
  );
}

function Post({
  slug,
  item,
  selected,
  you: isYou,
  now,
}: {
  slug: string;
  item: ThreadItemDto;
  selected: boolean;
  /** Whether a poster's name is the Operator's. */
  you: (poster: string) => boolean;
  now: number;
}) {
  const { thread } = item;
  const you = item.source !== "schedule" && isYou(thread.poster);
  const waiting = item.needsYou.kind !== "none";
  const stage = STAGE[item.stage];
  const closed = item.group === "complete";
  const replies = `${thread.replies} ${thread.replies === 1 ? "reply" : "replies"}`;
  return (
    <article
      id={postId(item.id)}
      className="thread-post"
      data-selected={selected || undefined}
      data-attention={waiting || undefined}
    >
      <PosterAvatar item={item} you={you} />
      <div className="thread-post-body">
        <p className="thread-meta">
          {waiting && (
            <span className="tag-attention">
              <Icon name="circle-alert" className="size-icon-sm" />
              Needs you
            </span>
          )}
          <span className="thread-poster">{you ? "You" : thread.poster}</span>
          <span className="thread-via">via {INTAKE[item.source]}</span>
          <time dateTime={thread.createdAt} title={thread.createdAt}>
            {timeOfDay(thread.createdAt)}
          </time>
          <span className="tabular-nums">#{item.id}</span>
        </p>
        <h3 className="thread-title">
          <Link
            to="/f/$slug/threads"
            params={{ slug }}
            search={{ item: item.id }}
            resetScroll={false}
          >
            {item.title}
          </Link>
        </h3>
        {thread.requestLine && thread.requestLine !== item.title && (
          <p className="thread-request">{plainLine(thread.requestLine)}</p>
        )}
        <ul className="thread-tags" aria-label="Status">
          {waiting && (
            <li className={`chip ${TONE[NEEDS_YOU_TONE[item.needsYou.kind]]}`}>
              {item.needsYou.label}
            </li>
          )}
          <li className="thread-tag">
            <span
              className={`thread-stage-dot ${TONE_FILL[stage.tone]}`}
              data-live={item.agent.running || undefined}
              aria-hidden="true"
            />
            {stage.label}
            {item.agent.running && (
              <span className="sr-only">, {item.agent.name} running</span>
            )}
          </li>
          {thread.pr && (
            <li className="thread-tag">
              <Icon
                name={thread.pr.merged ? "git-merge" : "git-pull-request"}
                className="size-icon-sm"
              />
              PR {thread.pr.label}
              {thread.pr.merged ? " merged" : closed ? "" : " open"}
            </li>
          )}
          {thread.repo && (
            <li className="thread-tag font-mono">{thread.repo}</li>
          )}
          {item.waitsFor && !item.waitsFor.closed && (
            <li className="thread-tag">
              <Icon name="link" className="size-icon-sm" />
              Waits for {item.waitsFor.factory} #{item.waitsFor.id}
            </li>
          )}
        </ul>
        {thread.replies > 0 && (
          <p className="thread-replies">
            {thread.agents.length > 0 && (
              <span className="thread-repliers">
                {thread.agents.map((agent) => (
                  <span
                    key={agent.name}
                    className={`agent-avatar ${AGENT_TILE[agent.type]}`}
                    title={agent.name}
                    aria-hidden="true"
                  >
                    {agent.name[0]?.toUpperCase()}
                  </span>
                ))}
                <span className="sr-only">
                  {thread.agents.map((agent) => agent.name).join(", ")}:
                </span>
              </span>
            )}
            <span className="thread-reply-count">{replies}</span>
            {thread.lastReplyAt && (
              <time
                className="text-muted"
                dateTime={thread.lastReplyAt}
                title={thread.lastReplyAt}
              >
                Last reply {relativeTime(thread.lastReplyAt, now)}
              </time>
            )}
          </p>
        )}
      </div>
    </article>
  );
}

/** The selected work item beside the feed, as its own page shows it. */
function ThreadPanel({ slug, id }: { slug: string; id: number }) {
  const { data, error } = useQuery(itemQuery(id));
  const navigate = useNavigate();
  const close = () =>
    void navigate({
      to: "/f/$slug/threads",
      params: { slug },
      search: {},
      resetScroll: false,
    });
  // Escape closes the panel, unless a field or an open menu wants it.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !target.closest("input, textarea, select, [role=menu], [role=dialog]")
    )
      close();
  };
  return (
    <aside
      className="thread-panel"
      aria-label={`Work item #${id}`}
      onKeyDown={onKeyDown}
    >
      <ResizeHandle
        size={THREAD_PANEL}
        edge="left"
        label="Resize the thread panel"
      />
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
          Thread <span className="text-muted">#{id}</span>
        </span>
        <Link
          className="channel-icon"
          to="/items/$itemId"
          params={{ itemId: String(id) }}
          aria-label="Open as a page"
          title="Open as a page"
        >
          <Icon name="square-arrow-out-up-right" className="size-icon" />
        </Link>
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
      <div className="thread-panel-body">
        {data ? (
          <ItemView key={data.id} item={data} />
        ) : (
          <p className="text-meta text-muted" role="status">
            {error ? error.message : "Loading…"}
          </p>
        )}
      </div>
    </aside>
  );
}

type Mode = "ask" | "work";

/**
 * The composer under the feed. Ask (the default) starts a Conversation with
 * the factory's Foreman, read-only; New work starts a work item through the
 * same path as the New work dialog, and the dialog itself, carrying the
 * text, sets the rest.
 */
function ThreadComposer({ slug }: { slug: string }) {
  const id = useId();
  const [mode, setMode] = useState<Mode>("ask");
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  // @factory mentions ask other factories' Foremen too (#147).
  const mention = useFactoryMention({ text, setText, input });
  const [dialog, setDialog] = useState(false);
  const { data: options } = useQuery(newWorkQuery(slug));
  const client = useQueryClient();
  const navigate = useNavigate();
  const open = (search: { item: number } | { conversation: number }) =>
    void navigate({
      to: "/f/$slug/threads",
      params: { slug },
      search,
      resetScroll: false,
    });
  const create = useMutation({
    mutationFn: (json: NewWork) => createWork(slug, json),
    onSuccess: ({ id: itemId }) => {
      setText("");
      void client.invalidateQueries({ queryKey: ["items"] });
      open({ item: itemId });
    },
  });
  const ask = useMutation({
    mutationFn: (message: string) => startConversation(slug, message),
    onSuccess: ({ conversation }) => {
      setText("");
      void client.invalidateQueries({ queryKey: ["conversations"] });
      open({ conversation: conversation.id });
    },
  });
  const value = text.trim();
  // /report posts a report in either mode: it is never a Work Item (#146).
  const report = value.toLowerCase() === "/report";
  const asking = mode === "ask" || report;
  const pending = asking ? ask : create;
  const ready = options?.ready ?? false;
  // Asking needs no definition: a held factory answers once it can start.
  const canSend = value !== "" && !pending.isPending && (asking || ready);
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    if (asking) {
      ask.mutate(value);
      return;
    }
    if (!options) return;
    create.mutate({
      title: titleOf(value),
      request: value,
      issueUrl: "",
      repo: null,
      automation: options.defaults.automation ?? null,
      budgetUsd: options.defaults.budgetUsd,
      requester: options.defaults.requester,
      spec: false,
    });
  };
  const switchMode = (next: Mode) => {
    setMode(next);
    create.reset();
    ask.reset();
  };
  return (
    <div className="thread-composer-dock">
      <form
        className="thread-composer"
        data-mode={mode}
        onSubmit={submit}
        // A refusal belongs to the submitted text; editing clears it.
        onChange={() => pending.error && pending.reset()}
      >
        <Segmented<Mode>
          label="Composer"
          className="composer-mode"
          value={mode}
          onChange={switchMode}
          options={[
            {
              value: "ask",
              label: (
                <>
                  <Icon name="message-circle" className="size-icon-sm" />
                  Ask the Foreman
                </>
              ),
              name: "Ask the Foreman",
            },
            {
              value: "work",
              label: (
                <>
                  <Icon name="plus" className="size-icon-sm" />
                  New work
                </>
              ),
              name: "New work",
            },
          ]}
        />
        <label htmlFor={id} className="sr-only">
          {mode === "ask"
            ? `Ask the Foreman of #${slug}`
            : `New work for #${slug}`}
        </label>
        {mode === "ask" && mention.list}
        <textarea
          ref={input}
          id={id}
          rows={2}
          className="thread-composer-input"
          placeholder={
            mode === "ask"
              ? `Ask the Foreman of #${slug}, brainstorm, or /report…`
              : `Describe new work for #${slug}…`
          }
          value={text}
          {...(mode === "ask" && mention.comboboxProps)}
          onChange={(event) => {
            setText(event.target.value);
            if (mode === "ask")
              mention.track(event.target.value, event.target.selectionStart);
          }}
          onSelect={(event) =>
            mode === "ask" &&
            mention.track(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            )
          }
          onBlur={mention.close}
          onKeyDown={(event) => {
            if (mode === "ask" && mention.onKeyDown(event)) return;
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
          {mode === "work" && (
            <button
              type="button"
              className="thread-composer-more"
              onClick={() => setDialog(true)}
            >
              <Icon name="sliders" className="size-icon-sm" />
              Repository, Budget, Spec…
            </button>
          )}
          <span className="thread-composer-hint">
            {mode === "ask"
              ? "Starts a conversation · read-only · Enter to send"
              : "Starts a Work Item · Enter to start"}
          </span>
          <button
            type="submit"
            className="thread-send"
            aria-label={mode === "ask" ? "Ask the Foreman" : "Start work item"}
            title={mode === "ask" ? "Ask the Foreman" : "Start work item"}
            disabled={!canSend}
          >
            <Icon name="send" className="size-icon" />
          </button>
        </div>
        {mode === "work" && options && !ready && (
          <p className="form-error" role="alert">
            No valid factory definition is loaded, so work can't be created.
          </p>
        )}
        {pending.error && (
          <p className="form-error" role="alert">
            {pending.error.message}
          </p>
        )}
      </form>
      {/* Outside the form: its submit would otherwise bubble into this one. */}
      <NewWorkDialog
        slug={slug}
        open={dialog}
        onOpenChange={setDialog}
        prefill={
          value
            ? {
                title: titleOf(value),
                request: value,
                repo: null,
                automation: options?.defaults.automation ?? null,
              }
            : undefined
        }
      />
    </div>
  );
}
