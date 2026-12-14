import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useFactories } from "../../app/factory";
import { homeConversationsQuery, startHomeConversation } from "../../lib/api";
import { dayLabel } from "../../lib/format";
import { EmptyState } from "../../ui/empty-state";
import { Icon } from "../../ui/icons";
import { useNow } from "../item/item-cards";
import {
  ConversationPanel,
  ConversationPost,
  conversationPostId,
} from "../threads/conversation-thread";
import { useFactoryMention } from "../threads/factory-mention";

/**
 * Home (#147): the Conversations that span factories and the daily digest.
 * A message's @mentions name the Foremen who answer, each in turn.
 */
export function Home({ selected }: { selected: number | undefined }) {
  const { data, error } = useQuery(homeConversationsQuery());
  const now = useNow(60_000);
  const talks = data?.conversations ?? [];
  // Oldest first, so the newest sits by the composer, as in Threads.
  const ordered = [...talks].sort((a, b) =>
    a.updatedAt.localeCompare(b.updatedAt),
  );
  const days: { label: string; talks: typeof talks }[] = [];
  for (const talk of ordered) {
    const label = dayLabel(talk.updatedAt, now);
    const day = days.at(-1);
    if (day?.label === label) day.talks.push(talk);
    else days.push({ label, talks: [talk] });
  }
  const anchor =
    selected === undefined ? undefined : conversationPostId(selected);

  const router = useRouter();
  const loaded = data !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again when the posts or the selection change.
  useEffect(() => {
    if (!loaded) return;
    const place = () => {
      if (anchor !== undefined)
        document.getElementById(anchor)?.scrollIntoView({ block: "nearest" });
      else window.scrollTo({ top: document.documentElement.scrollHeight });
    };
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
        <header className="home-header">
          <Icon name="home" className="size-icon text-muted" />
          <h1 id="home-heading" className="home-title">
            Home
          </h1>
          <p className="home-sub">
            Ask across factories: @mention a factory's Foreman, or type /report.
          </p>
        </header>
        <div className="thread-feed">
          {!data && (
            <p className="text-meta text-muted" role="status">
              {error ? error.message : "Loading Home…"}
            </p>
          )}
          {data && talks.length === 0 && (
            <EmptyState icon="home" title="Nothing in Home yet">
              Mention a factory's Foreman below, like @harbor, and it answers
              here. The daily digest posts here too, once you enable it in
              Automations.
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
              {day.talks.map((talk) => (
                <ConversationPost
                  key={talk.id}
                  slug={null}
                  conversation={talk}
                  selected={talk.id === selected}
                  now={now}
                />
              ))}
            </section>
          ))}
        </div>
        <HomeComposer />
      </section>
      {selected !== undefined && (
        <ConversationPanel key={selected} slug={null} id={selected} />
      )}
    </div>
  );
}

/** Home's composer: no mode switch; @mentions name who answers. */
function HomeComposer() {
  const id = useId();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const mention = useFactoryMention({ text, setText, input });
  const factories = useFactories() ?? [];
  const client = useQueryClient();
  const navigate = useNavigate();
  const ask = useMutation({
    mutationFn: startHomeConversation,
    onSuccess: ({ conversation }) => {
      setText("");
      void client.invalidateQueries({ queryKey: ["conversations"] });
      void navigate({
        to: "/home",
        search: { conversation: conversation.id },
        resetScroll: false,
      });
    },
  });
  const value = text.trim();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (value && !ask.isPending) ask.mutate(value);
  };
  const names = factories.slice(0, 3).map((f) => `@${f.slug}`);
  const placeholder = names.length
    ? `Ask ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]}, or type /report…`
    : "Ask, or type /report…";
  return (
    <div className="thread-composer-dock">
      <form
        className="thread-composer"
        onSubmit={submit}
        onChange={() => ask.error && ask.reset()}
      >
        <label htmlFor={id} className="sr-only">
          Ask in Home
        </label>
        {mention.list}
        <textarea
          ref={input}
          id={id}
          rows={2}
          className="thread-composer-input"
          placeholder={placeholder}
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
          <span className="thread-composer-hint">
            Each Foreman you mention answers in turn · read-only · Enter to send
          </span>
          <button
            type="submit"
            className="thread-send"
            aria-label="Ask"
            title="Ask"
            disabled={!value || ask.isPending}
          >
            <Icon name="send" className="size-icon" />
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
