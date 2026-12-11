import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
  ItemViewDto,
  Stage,
  ThreadItemDto,
  Tone,
} from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import {
  activityQuery,
  createWork,
  itemQuery,
  type NewWork,
  newWorkQuery,
} from "../../lib/api";
import { dayLabel, relativeTime, timeOfDay } from "../../lib/format";
import { EmptyState } from "../../ui/empty-state";
import { Icon } from "../../ui/icons";
import { TONE, TONE_FILL } from "../../ui/tone";
import { useNow } from "../item/item-cards";
import { ItemView } from "../item/item-view";
import { NewWorkDialog } from "../new-work/newWork";

const INTAKE: Record<ItemViewDto["source"], string> = {
  github: "GitHub",
  telegram: "Telegram",
  slack: "Slack",
  schedule: "Schedule",
  manual: "Manual",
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

/** A request's first line without its Markdown marks, for the post. */
export const plainLine = (line: string) =>
  line
    .replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/, "")
    .replace(/(\*\*|__|\*|_|`)(.+?)\1/g, "$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

/**
 * A factory's Threads: one post per work item, oldest first by day, the
 * composer under them, and the selected item in a panel beside the feed.
 */
export function Threads({
  slug,
  selected,
}: {
  slug: string;
  selected: number | undefined;
}) {
  const { data, error } = useQuery(activityQuery(slug));
  // New work from this page is requested in the Operator's name.
  const operator = useQuery(newWorkQuery(slug)).data?.defaults.requester;
  const now = useNow(60_000);
  const items = [...(data?.items ?? [])].sort(
    (a, b) =>
      a.thread.createdAt.localeCompare(b.thread.createdAt) || a.id - b.id,
  );
  const days: { label: string; items: ThreadItemDto[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.thread.createdAt, now);
    const day = days.at(-1);
    if (day?.label === label) day.items.push(item);
    else days.push({ label, items: [item] });
  }

  // The newest post sits by the composer; a selected one is brought into
  // view. The router puts a newly rendered page at the top, a redirect
  // twice, so this runs again once it has.
  const router = useRouter();
  const placed = useRef(false);
  useEffect(() => {
    if (!data) return;
    const place = () => {
      if (selected !== undefined)
        document
          .getElementById(postId(selected))
          ?.scrollIntoView({ block: "nearest" });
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
  }, [data, selected, router]);
  // Closing the panel puts focus back on the post it showed.
  const shown = useRef(selected);
  useEffect(() => {
    const closed = shown.current;
    shown.current = selected;
    if (closed !== undefined && selected === undefined)
      document
        .querySelector<HTMLElement>(`#${postId(closed)} .thread-title a`)
        ?.focus();
  }, [selected]);

  return (
    <div className="threads" data-selected={selected ? "" : undefined}>
      <section className="thread-column" aria-labelledby={`${slug}-threads`}>
        <h1 id={`${slug}-threads`} className="sr-only">
          Threads
        </h1>
        <div className="thread-feed">
          {!data && (
            <p className="text-meta text-muted" role="status">
              {error ? error.message : "Loading threads…"}
            </p>
          )}
          {data && items.length === 0 && (
            <EmptyState icon="message-square" title="No threads yet">
              Describe new work below, and the factory starts it as a thread.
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
              {day.items.map((item) => (
                <Post
                  key={item.id}
                  slug={slug}
                  item={item}
                  selected={item.id === selected}
                  you={(poster) => poster === "You" || poster === operator}
                  now={now}
                />
              ))}
            </section>
          ))}
        </div>
        <ThreadComposer slug={slug} />
      </section>
      {selected !== undefined && <ThreadPanel slug={slug} id={selected} />}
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

/**
 * New work in this factory from one line of text, through the same path as
 * the New work dialog; the dialog itself, carrying the text, for the rest.
 */
function ThreadComposer({ slug }: { slug: string }) {
  const id = useId();
  const [text, setText] = useState("");
  const [dialog, setDialog] = useState(false);
  const { data: options } = useQuery(newWorkQuery(slug));
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (json: NewWork) => createWork(slug, json),
    onSuccess: ({ id: itemId }) => {
      setText("");
      void client.invalidateQueries({ queryKey: ["items"] });
      void navigate({
        to: "/f/$slug/threads",
        params: { slug },
        search: { item: itemId },
        resetScroll: false,
      });
    },
  });
  const value = text.trim();
  const ready = options?.ready ?? false;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!value || !options || !ready || create.isPending) return;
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
  return (
    <div className="thread-composer-dock">
      <form
        className="thread-composer"
        onSubmit={submit}
        // A refusal belongs to the submitted text; editing clears it.
        onChange={() => create.error && create.reset()}
      >
        <label htmlFor={id} className="sr-only">
          New work for #{slug}
        </label>
        <textarea
          id={id}
          rows={2}
          className="thread-composer-input"
          placeholder={`Describe new work for #${slug}…`}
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
          <button
            type="button"
            className="thread-composer-more"
            onClick={() => setDialog(true)}
          >
            <Icon name="sliders" className="size-icon-sm" />
            Repository, Budget, Spec…
          </button>
          <span className="thread-composer-hint">
            Enter to start · Shift+Enter for a new line
          </span>
          <button
            type="submit"
            className="thread-send"
            aria-label="Start work item"
            title="Start work item"
            disabled={!value || !ready || create.isPending}
          >
            <Icon name="send" className="size-icon" />
          </button>
        </div>
        {options && !ready && (
          <p className="form-error" role="alert">
            No valid factory definition is loaded, so work can't be created.
          </p>
        )}
        {create.error && (
          <p className="form-error" role="alert">
            {create.error.message}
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
