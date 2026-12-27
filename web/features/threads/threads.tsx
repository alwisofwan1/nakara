import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ResizeHandle, THREAD_PANEL } from "../../ui/resize-handle";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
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
  ItemViewDto,
  Stage,
  ThreadItemDto,
  Tone,
} from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import {
  activityQuery,
  archivedConversationsQuery,
  createWork,
  itemQuery,
  type NewWork,
  newWorkQuery,
  startConversation,
  timelineQuery,
} from "../../lib/api";
import { relativeTime, timeOfDay } from "../../lib/format";
import { EmptyState } from "../../ui/empty-state";
import { Icon } from "../../ui/icons";
import { Segmented } from "../../ui/segmented";
import { TONE, TONE_FILL } from "../../ui/tone";
import { CancelDialog, type Item, money, useNow } from "../item/item-cards";
import { itemStatus } from "../item/thread-header";
import { ItemView, Properties } from "../item/item-view";
import { isLive, isQueued, waitsForTag } from "../item/links";
import { Popover } from "../../ui/popover";
import { NewWorkDialog } from "../new-work/newWork";
import {
  ConversationPanel,
  ConversationPost,
  conversationPostId,
} from "./conversation-thread";
import {
  DeleteArchivedButton,
  DeleteConversationsDialog,
} from "./delete-conversations";
import { useFactoryMention } from "./factory-mention";
import { loadedPosts, Older } from "./older";
import { useFactories } from "../../app/factory";
import { useDocked, usePhone, useViewportWidth } from "../../app/phone";
import { showFilterCounts } from "../../app/phone-layout";
import { composerExpanded } from "./composer-layout";
import { PhoneRow } from "./phone-row";
import { PhoneThreadHeader } from "./phone-thread-header";
import { threadMenu } from "./thread-menu";
import { useComposerTall } from "./use-composer-tall";
import * as Dialog from "@radix-ui/react-dialog";
import { NewBelow } from "./new-below";
import {
  archivedTimeline,
  type Entry,
  type Filter,
  doneDayOf,
  feedTimeline,
  postId,
  type TimelineDay,
} from "./feed";
import { useStickToBottom } from "../../lib/bottom-anchor";
import { AttachButton, ComposerFiles, useAttachments } from "./composer-files";

const INTAKE: Record<ItemViewDto["source"], string> = {
  github: "GitHub",
  telegram: "Telegram",
  slack: "Slack",
  schedule: "Schedule",
  manual: "Manual",
  conversation: "Conversation",
  mcp: "MCP",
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

/** A request's first line without its Markdown marks, for the post. */
export const plainLine = (line: string) =>
  line
    .replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/, "")
    .replace(/(\*\*|__|\*|_|`)(.+?)\1/g, "$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

/**
 * A factory's Threads in chat order (#230): one post per work item or
 * Conversation where it began, oldest at the top and the newest by the
 * composer; what needs the Operator pinned above; the selected one in a panel
 * beside the feed.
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
  // Needs you reads every open Work Item; the timeline loads a page at a time (#234).
  const activity = useQuery(activityQuery(slug)).data;
  const pages = useInfiniteQuery(timelineQuery(slug));
  const { data, error } = pages;
  const description = useFactories()?.find(
    (factory) => factory.slug === slug,
  )?.description;
  const archived =
    useQuery(archivedConversationsQuery(slug)).data?.conversations ?? [];
  // New work from this page is requested in the Operator's name.
  const operator = useQuery(newWorkQuery(slug)).data?.defaults.requester;
  const now = useNow(60_000);
  const [filter, setFilter] = useState<Filter>("all");
  const phone = usePhone();
  const width = useViewportWidth();
  // The confirmation of Delete all archived (#237).
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const { items: allItems, conversations: allTalks } = loadedPosts(data);
  const totals = data?.pages[0]?.totals ?? { items: 0, conversations: 0 };
  const timeline = feedTimeline(allItems, allTalks, filter, now);
  const needsYou = feedTimeline(
    activity?.items ?? [],
    [],
    filter,
    now,
  ).needsYou;
  const days =
    filter === "archived" ? archivedTimeline(archived, now) : timeline.days;
  const count =
    needsYou.length +
    days.reduce((n, day) => n + day.entries.length + day.done.length, 0);
  const anchor =
    selected !== undefined
      ? postId(selected)
      : selectedConversation !== undefined
        ? conversationPostId(selectedConversation)
        : undefined;
  // Done days start collapsed; the one holding the selected post opens.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const selectedDay = doneDayOf(days, anchor);
  const isOpen = (label: string) => toggled.get(label) ?? label === selectedDay;
  const flip = (label: string) =>
    setToggled((was) => new Map(was).set(label, !isOpen(label)));
  // A day a selection opened stays open once the panel closes, so focus can
  // return to its post.
  useEffect(() => {
    if (selectedDay !== undefined)
      setToggled((was) => new Map(was).set(selectedDay, true));
  }, [selectedDay]);

  // The feed opens at its foot, by the newest post (#230); a selected post in
  // the timeline is brought into view instead. The router puts a newly
  // rendered page at the top, a redirect twice, so this runs again once it has.
  const router = useRouter();
  const loaded = data !== undefined;
  const placed =
    anchor !== undefined &&
    days.some((day) =>
      [...day.entries, ...day.done].some((e) => e.key === anchor),
    );
  const bottom = useStickToBottom(
    loaded,
    filter,
    placed,
    days.flatMap((day) => [...day.entries, ...day.done].map((e) => e.key)),
  );
  // Opening or folding a day's Done row keeps the row where it is (#230).
  const toggle = (label: string, row: Element | null) =>
    bottom.keepInPlace(row, () => flip(label));
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again whenever the posts change (data, talks), as well as on a new selection.
  useEffect(() => {
    if (!loaded || anchor === undefined) return;
    const place = () =>
      document.getElementById(anchor)?.scrollIntoView({ block: "nearest" });
    const frame = requestAnimationFrame(place);
    const stop = router.subscribe("onRendered", () =>
      requestAnimationFrame(place),
    );
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [loaded, data, anchor, router]);
  // Closing the panel puts focus back on the post it showed.
  const shown = useRef(anchor);
  useEffect(() => {
    const closed = shown.current;
    shown.current = anchor;
    if (closed !== undefined && anchor === undefined)
      (
        document.querySelector<HTMLElement>(`#${closed} .thread-title a`) ??
        document.querySelector<HTMLElement>(`[data-pinned="${closed}"]`)
      )?.focus();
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
    archived: {
      title: "Nothing archived",
      text: "Archive a Conversation from its panel; idle ones are archived after the days set in Settings.",
    },
    conversations: {
      title: "No conversations yet",
      text: "Ask the Foreman below: it answers from the factory and its code, read-only.",
    },
  };

  const filters: [Filter, string, number][] = [
    ["all", "All", totals.items + totals.conversations],
    ["items", "Work Items", totals.items],
    ["conversations", "Conversations", totals.conversations],
    ["archived", "Archived", archived.length],
  ];
  // On a narrow phone only the selected filter has room for its count (#43).
  const everyCount =
    !phone ||
    showFilterCounts({
      width,
      digits: filters.map(([, , count]) => count).join("").length,
    });

  const renderEntry = (entry: Entry) =>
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
    );

  // Each day: its divider, its posts, then its done Work Items folded (#230).
  const timelineDays = days.map((day) => (
    <section key={day.label} className="thread-day" aria-label={day.label}>
      <h2 className="thread-day-label">
        <span>{day.label}</span>
      </h2>
      {day.entries.map(renderEntry)}
      {day.done.length > 0 && (
        <DoneDay
          day={day}
          open={isOpen(day.label)}
          onToggle={(row) => toggle(day.label, row)}
        >
          {day.done.map(renderEntry)}
        </DoneDay>
      )}
    </section>
  ));

  return (
    <div className="threads" data-selected={anchor ? "" : undefined}>
      <section className="thread-column" aria-labelledby={`${slug}-threads`}>
        <h1 id={`${slug}-threads`} className="sr-only">
          Threads
        </h1>
        {loaded &&
          (totals.items > 0 ||
            totals.conversations > 0 ||
            archived.length > 0) && (
            <div className="thread-filter">
              <Segmented<Filter>
                label="Show"
                value={filter}
                onChange={setFilter}
                options={filters.map(([value, label, count]) => ({
                  value,
                  name: `${label}, ${count}`,
                  label: (
                    <>
                      {label}
                      {(everyCount || value === filter) && (
                        <span className="segmented-count">{count}</span>
                      )}
                    </>
                  ),
                }))}
              />
              {filter !== "archived" && needsYou.length > 0 && (
                <div className="thread-pinned-area">
                  <NeedsYou slug={slug} entries={needsYou} />
                </div>
              )}
            </div>
          )}
        <div className="thread-feed">
          {!data && (
            <p className="text-meta text-muted" role="status">
              {error ? error.message : "Loading threads…"}
            </p>
          )}
          {data && filter !== "archived" && count > 0 && (
            <Older
              pages={pages}
              seek={
                anchor !== undefined &&
                !placed &&
                !needsYou.some((e) => e.key === anchor)
              }
              beginning={
                <>
                  <h2 className="thread-beginning-title">
                    This is the very beginning of #{slug}
                  </h2>
                  {description && (
                    <p className="thread-beginning-text">{description}</p>
                  )}
                </>
              }
            />
          )}
          {data && count === 0 && (
            <EmptyState icon="message-square" title={empty[filter].title}>
              {empty[filter].text}
            </EmptyState>
          )}
          {filter === "archived"
            ? archived.length > 0 && (
                <section
                  className="thread-section"
                  aria-labelledby={`${slug}-archived`}
                >
                  <div className="thread-section-head">
                    <h2
                      id={`${slug}-archived`}
                      className="thread-section-label"
                    >
                      <Icon name="archive" className="size-icon-sm" />
                      Archived
                    </h2>
                    <DeleteArchivedButton onClick={() => setDeleting(true)} />
                  </div>
                  {timelineDays}
                </section>
              )
            : timelineDays}
        </div>
        <ThreadComposer
          slug={slug}
          above={<NewBelow shown={bottom.newBelow} onJump={bottom.jump} />}
        />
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
      <DeleteConversationsDialog
        open={deleting}
        scope={{ slug }}
        onOpenChange={setDeleting}
        onDeleted={(ids) => {
          if (
            selectedConversation !== undefined &&
            ids.includes(selectedConversation)
          )
            void navigate({
              to: "/f/$slug/threads",
              params: { slug },
              search: {},
              resetScroll: false,
            });
        }}
      />
    </div>
  );
}

/**
 * What needs the Operator (#230), pinned above the feed so it shows while the
 * feed sits at its newest post: a link per Work Item, oldest first. Past
 * three it starts folded to its heading.
 */
function NeedsYou({
  slug,
  entries,
}: {
  slug: string;
  entries: readonly Entry[];
}) {
  const id = useId();
  const [open, setOpen] = useState(entries.length <= 3);
  const phone = usePhone();
  return (
    <nav className="thread-pinned" aria-labelledby={`${id}-label`}>
      <button
        type="button"
        id={`${id}-label`}
        className="thread-pinned-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <Icon
          name="circle-alert"
          className={phone ? "size-icon-rail" : "size-icon-sm"}
        />
        Needs you
        <span className="segmented-count">{entries.length}</span>
        <Icon
          name="chevron-down"
          className="thread-done-chevron size-icon-sm"
        />
      </button>
      <ul id={id} className="thread-pinned-list" hidden={!open}>
        {entries.map(
          (entry) =>
            entry.kind === "item" && (
              <li key={entry.key}>
                <Link
                  to="/f/$slug/threads"
                  params={{ slug }}
                  search={{ item: entry.item.id }}
                  resetScroll={false}
                  className="thread-pinned-link"
                  data-pinned={entry.key}
                >
                  <span className="thread-pinned-title">
                    {entry.item.title}
                  </span>
                  <span
                    className={
                      phone
                        ? "thread-pinned-state"
                        : `chip ${TONE[NEEDS_YOU_TONE[entry.item.needsYou.kind]]}`
                    }
                  >
                    {entry.item.needsYou.label}
                  </span>
                </Link>
              </li>
            ),
        )}
      </ul>
    </nav>
  );
}

/** A day's done Work Items: one row that opens to show their posts. */
function DoneDay({
  day,
  open,
  onToggle,
  children,
}: {
  day: TimelineDay;
  open: boolean;
  onToggle: (row: Element) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="thread-done-day">
      <button
        type="button"
        className="thread-done-row"
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => onToggle(event.currentTarget)}
      >
        <Icon
          name="chevron-down"
          className="thread-done-chevron size-icon-sm"
        />
        <span className="sr-only">{day.label} · </span>
        {day.done.length} done
      </button>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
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
  const waitsFor = waitsForTag(item.waitsFor);
  const stage = STAGE[item.stage];
  const closed = item.group === "complete";
  const replies = `${thread.replies} ${thread.replies === 1 ? "reply" : "replies"}`;
  const link = (
    <Link
      to="/f/$slug/threads"
      params={{ slug }}
      search={{ item: item.id }}
      resetScroll={false}
    >
      {item.title}
    </Link>
  );
  const pr =
    thread.pr &&
    `PR ${thread.pr.label}${thread.pr.merged ? " merged" : closed ? "" : " open"}`;
  if (usePhone())
    return (
      <PhoneRow
        id={postId(item.id)}
        selected={selected}
        attention={waiting}
        icon={
          item.source === "schedule"
            ? "clock"
            : thread.pr?.merged
              ? "git-merge"
              : "git-pull-request"
        }
        running={item.agent.running}
        title={link}
        facts={[
          `#${item.id}`,
          !you && `${thread.poster} via ${INTAKE[item.source]}`,
          stage.label,
          item.agent.running && `${item.agent.name} running`,
          pr,
          thread.replies > 0 && replies,
        ]}
        at={thread.lastReplyAt ?? thread.createdAt}
        tags={[
          waiting && (
            <li key="needs" className="thread-tag thread-tag-offer">
              <Icon name="circle-alert" className="size-icon-sm" />
              <span className="sr-only">Needs you: </span>
              {item.needsYou.label}
            </li>
          ),
          thread.repo && (
            <li key="repo" className="thread-tag font-mono">
              {thread.repo}
            </li>
          ),
          item.waitsFor && !item.waitsFor.closed && (
            <li key="waits" className="thread-tag">
              <Icon name="link" className="size-icon-sm" />
              Waits for {item.waitsFor.factory} #{item.waitsFor.id}
            </li>
          ),
        ]}
      />
    );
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
        <h3 className="thread-title">{link}</h3>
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
              data-live={isLive(item.agent) || undefined}
              aria-hidden="true"
            />
            {stage.label}
            {isLive(item.agent) && (
              <span className="sr-only">, {item.agent.name} running</span>
            )}
          </li>
          {isQueued(item) && <li className="thread-tag">Queued</li>}
          {thread.pr && (
            <li className="thread-tag">
              <Icon
                name={thread.pr.merged ? "git-merge" : "git-pull-request"}
                className="size-icon-sm"
              />
              {pr}
            </li>
          )}
          {thread.repo && (
            <li className="thread-tag font-mono">{thread.repo}</li>
          )}
          {waitsFor && (
            <li className="thread-tag">
              <Icon name="link" className="size-icon-sm" />
              {waitsFor}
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
  const phone = usePhone();
  const [dialog, setDialog] = useState<"details" | "cancel" | null>(null);
  const closeDialog = (open: boolean) => !open && setDialog(null);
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
      {phone ? (
        <>
          <PhoneThreadHeader
            slug={slug}
            title={data?.title ?? `Work Item #${id}`}
            facts={
              data &&
              `${itemStatus(data).label} · ${money(data.budget.usedUsd)} of ${money(data.budget.limitUsd)}`
            }
            entries={
              data
                ? threadMenu({
                    kind: "item",
                    archived: false,
                    closed: data.closed,
                  })
                : []
            }
            onSelect={(entry) => {
              if (entry === "open-page")
                void navigate({
                  to: "/items/$itemId",
                  params: { itemId: String(id) },
                });
              else if (entry === "details" || entry === "cancel")
                setDialog(entry);
            }}
          />
          {data && (
            <>
              <DetailsDialog
                item={data}
                open={dialog === "details"}
                onOpenChange={closeDialog}
              />
              <CancelDialog
                item={data}
                open={dialog === "cancel"}
                onOpenChange={closeDialog}
              />
            </>
          )}
        </>
      ) : (
        <div className="thread-panel-bar">
          <span className="thread-panel-label">
            Thread <span className="text-muted">#{id}</span>
          </span>
          {data && (
            <Popover
              label="Details"
              title="Details: status, budget, runs"
              className="item-details-popover"
              button={<Icon name="info" className="size-icon" />}
            >
              <PanelDetails item={data} />
            </Popover>
          )}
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
      )}
      <div className="thread-panel-body thread-panel-body-item">
        {data ? (
          <ItemView key={data.id} item={data} panel />
        ) : (
          <p className="text-meta text-muted" role="status">
            {error ? error.message : "Loading…"}
          </p>
        )}
      </div>
    </aside>
  );
}

/** The same Details from a phone's thread menu (#43), as a dialog. */
function DetailsDialog({
  item,
  open,
  onOpenChange,
}: {
  item: Item;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          className="modal phone-details"
          aria-describedby={undefined}
        >
          <div className="modal-head">
            <Dialog.Title className="font-semibold">Details</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              ×
            </Dialog.Close>
          </div>
          <div className="modal-body">
            <PanelDetails item={item} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The panel's Details: the item page's Properties, in a popover. */
function PanelDetails({ item }: { item: Item }) {
  const now = useNow(30_000);
  return <Properties item={item} now={now} />;
}

type Mode = "ask" | "work";

/**
 * The composer under the feed. Ask (the default) starts a Conversation with
 * the factory's Foreman, read-only; New work starts a work item through the
 * same path as the New work dialog, and the dialog itself, carrying the
 * text, sets the rest.
 */
function ThreadComposer({
  slug,
  above,
}: {
  slug: string;
  /** Shown over the composer: the New activity pill (#230). */
  above?: ReactNode;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>("ask");
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  // @factory mentions ask other factories' Foremen too (#147).
  const mention = useFactoryMention({ text, setText, input });
  // Files go with a question (#182); New work takes text only.
  const attachments = useAttachments();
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
    mutationFn: (message: string) =>
      startConversation(slug, message, attachments.ids),
    onSuccess: ({ conversation }) => {
      setText("");
      attachments.clear();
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
  const canSend =
    !pending.isPending &&
    (asking ? attachments.canSend(text) : value !== "" && ready);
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
  // A phone's one-row pill (#43): its full form, with the mode switch and the
  // buttons under the text, opens on focus and stays while there is a draft.
  const phone = usePhone();
  const [focused, setFocused] = useState(false);
  const expanded =
    phone &&
    composerExpanded({ focused, text, files: attachments.files.length, mode });
  useComposerTall(phone, text, input);
  const dock = useRef<HTMLDivElement>(null);
  useDocked(dock, phone);
  const switchMode = (next: Mode) => {
    setMode(next);
    create.reset();
    ask.reset();
  };
  return (
    <div className="thread-composer-dock" ref={dock}>
      {above}
      <form
        className="thread-composer"
        data-mode={mode}
        data-list=""
        data-tall={expanded || undefined}
        onFocus={() => setFocused(true)}
        onBlur={(event) =>
          setFocused(event.currentTarget.contains(event.relatedTarget))
        }
        // A tap on a button keeps the field's focus, and with it the keyboard
        // and the open form.
        onMouseDown={(event) => {
          if (phone && !(event.target as Element).closest("textarea"))
            event.preventDefault();
        }}
        {...(mode === "ask" && attachments.dropProps)}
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
                  {phone ? "Ask" : "Ask the Foreman"}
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
        {mode === "ask" && <ComposerFiles attachments={attachments} />}
        <textarea
          onPaste={mode === "ask" ? attachments.onPaste : undefined}
          ref={input}
          id={id}
          rows={phone ? 1 : 2}
          className="thread-composer-input"
          placeholder={
            mode === "ask"
              ? phone
                ? `Ask the Foreman of #${slug}`
                : `Ask the Foreman of #${slug}, brainstorm, or /report…`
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
          {mode === "ask" && <AttachButton attachments={attachments} />}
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
            <Icon
              name="send"
              className={phone ? "size-icon-rail" : "size-icon"}
            />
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
