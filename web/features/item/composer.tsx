import {
  type FormEvent,
  type KeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentPresenceDto } from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import { sendItemMessage } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { useComposerTall } from "../threads/use-composer-tall";
import { FormError, type Item, useItemMutation } from "./item-cards";

/** The `@name` being typed right before the caret, if any. */
export function mentionAt(text: string, caret: number) {
  const match = /(^|\s)@([\w.-]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const query = match[2] ?? "";
  return { start: caret - query.length - 1, query };
}

/**
 * The work item's composer: messages the factory, as the Foreman reads them.
 * Enter sends, Shift+Enter adds a line, and `@` offers the factory's agents,
 * each with its presence on this item.
 */
export function Composer({
  item,
  onUpFromEmpty,
  phone = false,
}: {
  item: Item;
  /**
   * ArrowUp in an empty composer: the Threads panel takes the Operator to
   * the newest message, as Slack and cookout do.
   */
  onUpFromEmpty?: () => void;
  /** In a phone's open thread: one row until the text wraps (#43). */
  phone?: boolean;
}) {
  const id = useId();
  const listId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  const [mention, setMention] = useState<{
    start: number;
    query: string;
  } | null>(null);
  const [active, setActive] = useState(0);
  /** Where the caret goes once the text a mention changed is rendered. */
  const caretAt = useRef<number | null>(null);
  // The factory's agents, each working on this item or waking on mention;
  // the item's live updates carry their presence.
  const agents = item.agents;
  const mutation = useItemMutation((text: string) =>
    sendItemMessage(item.id, text),
  );
  const matches = mention
    ? agents.filter((agent) =>
        agent.name.toLowerCase().includes(mention.query.toLowerCase()),
      )
    : [];
  const open = mention !== null;
  const value = message.trim();

  const tall = useComposerTall(phone, message, input);

  // Grows with its text, from composer-min to composer-max (CSS), then scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Measure whenever the text changes.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    // A phone's own CSS does it there (use-composer-tall.ts).
    if (phone) el.style.height = "";
    else el.style.height = `${el.scrollHeight}px`;
    // Place the caret with the text that moved it, before any further key
    // lands: a frame later, fast typing would already be past it.
    const at = caretAt.current;
    if (at !== null) {
      caretAt.current = null;
      el.focus();
      el.setSelectionRange(at, at);
    }
  }, [message, phone, tall]);

  const track = (text: string, caret: number) => {
    const next = mentionAt(text, caret);
    if (next?.query !== mention?.query || !next !== !mention) setActive(0);
    setMention(next);
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!value || mutation.isPending) return;
    mutation.mutate(value, {
      onSuccess: () => {
        setMessage("");
        setMention(null);
      },
    });
  };
  const choose = (name: string) => {
    if (!mention) return;
    // The mention ends where its typed query ends.
    const caret = mention.start + 1 + mention.query.length;
    const inserted = `@${name} `;
    const next =
      message.slice(0, mention.start) + inserted + message.slice(caret);
    caretAt.current = mention.start + inserted.length;
    setMessage(next);
    setMention(null);
  };
  /** The @ button: start a mention at the caret, after a space if needed. */
  const startMention = () => {
    const el = input.current;
    const caret = el?.selectionStart ?? message.length;
    const before = message.slice(0, caret);
    const lead = before === "" || /\s$/.test(before) ? "@" : " @";
    const next = before + lead + message.slice(caret);
    const at = caret + lead.length;
    caretAt.current = at;
    setMessage(next);
    setActive(0);
    setMention({ start: at - 1, query: "" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (
      onUpFromEmpty &&
      !open &&
      event.key === "ArrowUp" &&
      event.currentTarget.value === ""
    ) {
      event.preventDefault();
      onUpFromEmpty();
      return;
    }
    if (open) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
      if (matches.length > 0) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive((active + step + matches.length) % matches.length);
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const agent = matches[active];
          if (agent) choose(agent.name);
          return;
        }
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form onSubmit={submit} className="composer" data-tall={tall || undefined}>
      <label className="sr-only" htmlFor={id}>
        Message the factory
      </label>
      <textarea
        ref={input}
        id={id}
        rows={1}
        className="composer-input"
        // Not "Answer the Foreman…" while a question waits: this sends a
        // message, and only the question card's own field answers it.
        placeholder="Reply to the Foreman…"
        value={message}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          open && matches[active] ? `${listId}-${active}` : undefined
        }
        onChange={(event) => {
          setMessage(event.target.value);
          track(event.target.value, event.target.selectionStart);
        }}
        onSelect={(event) =>
          track(event.currentTarget.value, event.currentTarget.selectionStart)
        }
        onBlur={() => setMention(null)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Agents"
          className="mention-list"
        >
          {matches.length === 0 ? (
            <p className="mention-empty">No agent matches @{mention?.query}</p>
          ) : (
            matches.map((agent, index) => (
              <MentionOption
                key={agent.name}
                id={`${listId}-${index}`}
                active={index === active}
                agent={agent}
                onPoint={() => setActive(index)}
                onChoose={() => choose(agent.name)}
              />
            ))
          )}
        </div>
      )}
      <div className="composer-bar">
        <button
          type="button"
          className="composer-at"
          aria-label="Mention an agent"
          title="Mention an agent"
          onMouseDown={(event) => event.preventDefault()}
          onClick={startMention}
        >
          @
        </button>
        <span className="composer-hint">
          Enter to send · Shift+Enter for a new line
        </span>
        <button
          type="submit"
          className="composer-send"
          aria-label="Send"
          title="Send"
          disabled={!value || mutation.isPending}
        >
          <Icon
            name="send"
            className={phone ? "size-icon-rail" : "size-icon"}
          />
        </button>
      </div>
      <FormError error={mutation.error} />
    </form>
  );
}

function MentionOption({
  id,
  active,
  agent,
  onPoint,
  onChoose,
}: {
  id: string;
  active: boolean;
  agent: AgentPresenceDto;
  onPoint: () => void;
  onChoose: () => void;
}) {
  return (
    <>
      {/* biome-ignore lint/a11y/useFocusableInteractive: The textarea keeps focus; aria-activedescendant points here. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Arrows, Enter and Tab on the textarea choose it. */}
      <div
        id={id}
        role="option"
        aria-selected={active}
        className="mention-option"
        // Keep the textarea's focus, and with it the caret.
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={onPoint}
        onClick={onChoose}
      >
        <span
          className={`mention-avatar ${AGENT_TILE[agent.type] ?? AGENT_TILE.CUSTOM}`}
          aria-hidden="true"
        >
          {agent.name[0]?.toUpperCase()}
        </span>
        <span className="mention-name">@{agent.name}</span>
        <span className="mention-harness">{agent.harness}</span>
        <span className="mention-presence" data-presence={agent.presence}>
          {agent.presence === "working" && (
            <span className="live-dot" aria-hidden="true" />
          )}
          {agent.presence}
        </span>
      </div>
    </>
  );
}
