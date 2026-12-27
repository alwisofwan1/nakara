import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useFactories } from "../../app/factory";
import { useDocked, usePhone } from "../../app/phone";
import { ChannelBar } from "../threads/channel-bar";
import { useComposerTall } from "../threads/use-composer-tall";
import {
  archivedHomeConversationsQuery,
  startHomeConversation,
  timelineQuery,
} from "../../lib/api";
import { EmptyState } from "../../ui/empty-state";
import { Icon } from "../../ui/icons";
import { Segmented } from "../../ui/segmented";
import { useNow } from "../item/item-cards";
import {
  ConversationPanel,
  ConversationPost,
  conversationPostId,
} from "../threads/conversation-thread";
import {
  DeleteArchivedButton,
  DeleteConversationsDialog,
} from "../threads/delete-conversations";
import { useFactoryMention } from "../threads/factory-mention";
import { NewBelow } from "../threads/new-below";
import { loadedPosts, Older } from "../threads/older";
import { archivedTimeline, feedTimeline } from "../threads/feed";
import { useStickToBottom } from "../../lib/bottom-anchor";
import {
  AttachButton,
  ComposerFiles,
  useAttachments,
} from "../threads/composer-files";

/**
 * Home (#147): the Conversations that span factories and the daily digest.
 * A message's @mentions name the Foremen who answer, each in turn.
 */
export function Home({ selected }: { selected: number | undefined }) {
  // A page at a time, newest first (#234).
  const pages = useInfiniteQuery(timelineQuery(null));
  const { data, error } = pages;
  const now = useNow(60_000);
  const talks = loadedPosts(data).conversations;
  const total = data?.pages[0]?.totals.conversations ?? 0;
  const archived =
    useQuery(archivedHomeConversationsQuery()).data?.conversations ?? [];
  // The feed, or the archived Conversations (#183).
  const [view, setView] = useState<"feed" | "archived">("feed");
  // The confirmation of Delete all archived (#237).
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const phone = usePhone();
  // Chat order, as the Threads feed (#230): oldest at the top, the newest by
  // the composer, each where it began.
  const days =
    view === "archived"
      ? archivedTimeline(archived, now)
      : feedTimeline([], talks, "conversations", now).days;
  const anchor =
    selected === undefined ? undefined : conversationPostId(selected);

  const router = useRouter();
  const loaded = data !== undefined;
  const placed =
    anchor !== undefined &&
    days.some((day) => day.entries.some((e) => e.key === anchor));
  const bottom = useStickToBottom(
    loaded,
    view,
    placed,
    days.flatMap((day) => day.entries.map((e) => e.key)),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again when the posts or the selection change.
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

  return (
    <div className="threads" data-selected={anchor ? "" : undefined}>
      <section className="thread-column" aria-labelledby="home-heading">
        {phone && (
          <ChannelBar
            name="all"
            description="Ask across factories: @mention a factory's Foreman, or type /report."
            state={{ text: "Every factory, and the daily digest" }}
            filter={view}
            filters={[
              { value: "feed", label: "Conversations", count: total },
              { value: "archived", label: "Archived", count: archived.length },
            ]}
            onFilter={setView}
          />
        )}
        <header className="home-header">
          <Icon name="home" className="size-icon text-muted" />
          <h1 id="home-heading" className="home-title">
            Home
          </h1>
          <p className="home-sub">
            Ask across factories: @mention a factory's Foreman, or type /report.
          </p>
        </header>
        {!phone && (view === "archived" || archived.length > 0) && (
          <div className="thread-filter">
            <Segmented<"feed" | "archived">
              label="Show"
              value={view}
              onChange={setView}
              options={(
                [
                  ["feed", "Conversations", total],
                  ["archived", "Archived", archived.length],
                ] as const
              ).map(([value, label, count]) => ({
                value,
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
              {error ? error.message : "Loading Home…"}
            </p>
          )}
          {view === "archived" && archived.length === 0 && (
            <EmptyState icon="home" title="Nothing archived">
              Archive a Conversation from its panel; idle ones are archived
              after the days set in Settings.
            </EmptyState>
          )}
          {view === "feed" && talks.length > 0 && (
            <Older
              pages={pages}
              seek={anchor !== undefined && !placed}
              beginning={
                <>
                  <h2 className="thread-beginning-title">
                    This is the very beginning of {phone ? "# all" : "Home"}
                  </h2>
                  <p className="thread-beginning-text">
                    Conversations across factories, and the daily digest.
                  </p>
                </>
              }
            />
          )}
          {view === "feed" && data && talks.length === 0 && (
            <EmptyState icon="home" title="Nothing in Home yet">
              Mention a factory's Foreman below, like @harbor, and it answers
              here. The daily digest posts here too, once you enable it in
              Automations.
            </EmptyState>
          )}
          {view === "archived" && archived.length > 0 && (
            <div className="thread-section-head">
              <h2 className="thread-section-label">
                <Icon name="archive" className="size-icon-sm" />
                Archived
              </h2>
              <DeleteArchivedButton onClick={() => setDeleting(true)} />
            </div>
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
              {day.entries.map(
                (entry) =>
                  entry.kind === "conversation" && (
                    <ConversationPost
                      key={entry.key}
                      slug={null}
                      conversation={entry.conversation}
                      selected={entry.conversation.id === selected}
                      now={now}
                    />
                  ),
              )}
            </section>
          ))}
        </div>
        <HomeComposer
          above={<NewBelow shown={bottom.newBelow} onJump={bottom.jump} />}
        />
      </section>
      {selected !== undefined && (
        <ConversationPanel key={selected} slug={null} id={selected} />
      )}
      <DeleteConversationsDialog
        open={deleting}
        scope={{ slug: null }}
        onOpenChange={setDeleting}
        onDeleted={(ids) => {
          if (selected !== undefined && ids.includes(selected))
            void navigate({
              to: phone ? "/all" : "/home",
              search: {},
              resetScroll: false,
            });
        }}
      />
    </div>
  );
}

/** Home's composer: no mode switch; @mentions name who answers. */
function HomeComposer({ above }: { above?: ReactNode }) {
  const id = useId();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const mention = useFactoryMention({ text, setText, input });
  const factories = useFactories() ?? [];
  const attachments = useAttachments();
  const phone = usePhone();
  const tall = useComposerTall(phone, text, input);
  const dock = useRef<HTMLDivElement>(null);
  useDocked(dock, phone);
  const client = useQueryClient();
  const navigate = useNavigate();
  const ask = useMutation({
    mutationFn: (message: string) =>
      startHomeConversation(message, attachments.ids),
    onSuccess: ({ conversation }) => {
      setText("");
      attachments.clear();
      void client.invalidateQueries({ queryKey: ["conversations"] });
      void navigate({
        to: phone ? "/all" : "/home",
        search: { conversation: conversation.id },
        resetScroll: false,
      });
    },
  });
  const value = text.trim();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (attachments.canSend(text) && !ask.isPending) ask.mutate(value);
  };
  const names = factories.slice(0, 3).map((f) => `@${f.slug}`);
  const placeholder = names.length
    ? `Ask ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]}, or type /report…`
    : "Ask, or type /report…";
  return (
    <div className="thread-composer-dock" ref={dock}>
      {above}
      <form
        className="thread-composer"
        data-tall={tall || undefined}
        {...attachments.dropProps}
        onSubmit={submit}
        onChange={() => ask.error && ask.reset()}
      >
        <label htmlFor={id} className="sr-only">
          Ask in Home
        </label>
        {mention.list}
        <ComposerFiles attachments={attachments} />
        <textarea
          onPaste={attachments.onPaste}
          ref={input}
          id={id}
          rows={phone ? 1 : 2}
          className="thread-composer-input"
          placeholder={
            phone && names[0] ? `Ask ${names[0]}, or /report` : placeholder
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
          <span className="thread-composer-hint">
            Each Foreman you mention answers in turn · read-only · Enter to send
          </span>
          <button
            type="submit"
            className="thread-send"
            aria-label="Ask"
            title="Ask"
            disabled={!attachments.canSend(text) || ask.isPending}
          >
            <Icon
              name="send"
              className={phone ? "size-icon-rail" : "size-icon"}
            />
          </button>
        </div>
        {ask.error && (
          <p className="form-error" role="alert">
            {ask.error.message}
          </p>
        )}
      </form>
    </div>
  );
}
