import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentPresenceDto } from "../../../src/web/api.ts";
import { AGENT_TILE } from "../../app/sidebar";
import { isPhone } from "../../app/phone";
import { sendItemMessage } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { useComposerTall } from "../threads/use-composer-tall";
import type { Purpose } from "./composer-purpose";
import { FormError, type Item, useItemMutation } from "./item-cards";

/** The `@name` being typed right before the caret, if any. */
export function mentionAt(text: string, caret: number) {
  const match = /(^|\s)@([\w.-]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const query = match[2] ?? "";
  return { start: caret - query.length - 1, query };
}

/**
 * What is being typed. When the screen turns past the drawer breakpoint, the
 * other layout's composer takes it over.
 */
let typing: { item: number; text: string; phone: boolean } | null = null;

/**
 * The work item's composer: messages the factory, as the Foreman reads them.
 * Enter sends, Shift+Enter adds a line, and `@` offers the factory's agents,
 * each with its presence on this item.
 */
export function Composer({
  item,
  onUpFromEmpty,
  phone,
}: {
  item: Item;
  /**
   * ArrowUp in an empty composer: the Threads panel takes the Operator to
   * the newest message, as Slack and cookout do.
   */
  onUpFromEmpty?: () => void;
  /** A phone's thread: its one text field, which takes answers too. */
  phone?: {
    purpose: Purpose;
    send: (text: string) => Promise<unknown>;
    /** What it answers was decided, and can still be undone. */
    busy?: boolean;
    onSent: () => void;
    input: RefObject<HTMLTextAreaElement | null>;
    /** What waits on the Operator, inside the composer over the field. */
    above: ReactNode;
  };
}) {
  const id = useId();
  const listId = useId();
  const own = useRef<HTMLTextAreaElement>(null);
  const input = phone?.input ?? own;
  const [message, setMessage] = useState(() =>
    typing?.item === item.id && typing.phone !== isPhone() ? typing.text : "",
  );
  const [mention, setMention] = useState<{
    start: number;
    query: string;
  } | null>(null);
  const [active, setActive] = useState(0);
  /** Where the caret goes once the text a mention changed is rendered. */
  const caretAt = useRef<number | null>(null);
  useEffect(() => {
    typing = { item: item.id, text: message, phone: isPhone() };
  }, [item.id, message]);
  useEffect(
    () => () => {
      // Closed, not turned: the next one starts empty.
      if (typing?.phone === isPhone()) typing = null;
    },
    [],
  );
  // The factory's agents, each working on this item or waking on mention;
  // the item's live updates carry their presence.
  const agents = item.agents;
  const mutation = useItemMutation((text: string) =>
    phone ? phone.send(text) : sendItemMessage(item.id, text),
  );
  const matches = mention
    ? agents.filter((agent) =>
        agent.name.toLowerCase().includes(mention.query.toLowerCase()),
      )
    : [];
  const open = mention !== null;
  const value = message.trim();

  // Only a message reaches the Foreman, who routes a mention to its agent.
  const mentions = !phone || phone.purpose.sends === "message";
  const onPhone = phone !== undefined;
  const tall = useComposerTall(onPhone, message, input);

  // Grows with its text, from composer-min to composer-max (CSS), then scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Measure whenever the text changes.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    // A phone's own CSS does it there (use-composer-tall.ts).
    if (onPhone) el.style.height = "";
    else el.style.height = `${el.scrollHeight}px`;
    // Place the caret with the text that moved it, before any further key
    // lands: a frame later, fast typing would already be past it.
    const at = caretAt.current;
    if (at !== null) {
      caretAt.current = null;
      el.focus();
      el.setSelectionRange(at, at);
    }
  }, [message, onPhone, tall]);

  const track = (text: string, caret: number) => {
    const next = mentions ? mentionAt(text, caret) : null;
    if (next?.query !== mention?.query || !next !== !mention) setActive(0);
    setMention(next);
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!value || mutation.isPending || phone?.busy) return;
    mutation.mutate(value, {
      onSuccess: () => {
        setMessage("");
        setMention(null);
        phone?.onSent();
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
    <form
      onSubmit={submit}
      className="composer"
      data-tall={tall || undefined}
      data-sends={phone?.purpose.sends}
      // A refusal belongs to the submitted text; editing clears it.
      onChange={() => phone && mutation.error && mutation.reset()}
    >
      {phone?.above}
      <label className="sr-only" htmlFor={id}>
        {phone?.purpose.label ?? "Message the factory"}
      </label>
      <textarea
        ref={input}
        id={id}
        rows={1}
        className="composer-input"
        // Not "Answer the Foreman…" while a question waits: this sends a
        // message, and only the question card's own field answers it.
        placeholder={phone?.purpose.placeholder ?? "Reply to the Foreman…"}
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
        {mentions && (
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
        )}
        <span className="composer-hint">
          Enter to send · Shift+Enter for a new line
        </span>
        <button
          type="submit"
          className="composer-send"
          aria-label={phone?.purpose.button ?? "Send"}
          title={phone?.purpose.button ?? "Send"}
          // On a phone a tap keeps the field's focus, and the keyboard.
          onMouseDown={(event) => phone && event.preventDefault()}
          disabled={!value || mutation.isPending || phone?.busy}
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
