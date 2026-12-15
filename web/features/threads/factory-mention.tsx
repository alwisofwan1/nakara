import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { FactoryAvatar, useFactories } from "../../app/factory";
import { COMMANDS, commandAt } from "../../lib/commands";
import { mentionAt } from "../item/composer";

/**
 * `@factory` mentions for a Conversation composer (#147): typing `@` offers
 * the factories' Foremen, and `/` at the start the commands (#181); arrows
 * move, Enter or Tab picks, Escape closes, and the textarea keeps focus
 * throughout (aria-activedescendant).
 */
export function useFactoryMention({
  text,
  setText,
  input,
}: {
  text: string;
  setText: (text: string) => void;
  input: RefObject<HTMLTextAreaElement | null>;
}) {
  const listId = useId();
  const factories = useFactories() ?? [];
  const [mention, setMention] = useState<{
    start: number;
    query: string;
    /** `/` offers commands; `@`, Foremen. */
    command?: boolean;
  } | null>(null);
  const [active, setActive] = useState(0);
  /** Where the caret goes once the text a pick changed is rendered. */
  const caretAt = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed whenever the text changes.
  useLayoutEffect(() => {
    const at = caretAt.current;
    const el = input.current;
    if (at === null || !el) return;
    caretAt.current = null;
    el.focus();
    el.setSelectionRange(at, at);
  }, [text]);

  const query = mention?.query.toLowerCase() ?? "";
  const matches: {
    key: string;
    label: string;
    about: string;
    color?: string;
    name?: string;
  }[] = !mention
    ? []
    : mention.command
      ? COMMANDS.filter((c) => c.name.startsWith(query)).map((c) => ({
          key: c.name,
          label: `/${c.name}${c.args ? ` ${c.args}` : ""}`,
          about: c.about,
        }))
      : factories
          .filter(
            (f) =>
              f.slug.toLowerCase().includes(query) ||
              f.name.toLowerCase().includes(query),
          )
          .map((f) => ({
            key: f.slug,
            label: `@${f.slug}`,
            about: `Foreman of ${f.name}`,
            color: f.avatarColor,
            name: f.name,
          }));
  const open = mention !== null;

  const track = (value: string, caret: number) => {
    const asked = commandAt(value, caret);
    const next = asked ? { ...asked, command: true } : mentionAt(value, caret);
    if (next?.query !== mention?.query || !next !== !mention) setActive(0);
    setMention(next);
  };
  const choose = (key: string) => {
    if (!mention) return;
    const caret = mention.start + 1 + mention.query.length;
    const inserted = `${mention.command ? "/" : "@"}${key} `;
    caretAt.current = mention.start + inserted.length;
    setText(text.slice(0, mention.start) + inserted + text.slice(caret));
    setMention(null);
  };
  /** Handles the keys an open list owns; true when it did. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      setMention(null);
      return true;
    }
    if (!matches.length) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((active + step + matches.length) % matches.length);
      return true;
    }
    // A command typed whole sends on Enter; Tab still completes it.
    if (
      event.key === "Enter" &&
      mention?.command &&
      matches[active]?.key === mention.query
    )
      return false;
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const match = matches[active];
      if (match) choose(match.key);
      return true;
    }
    return false;
  };

  return {
    track,
    onKeyDown,
    close: () => setMention(null),
    comboboxProps: {
      role: "combobox" as const,
      "aria-autocomplete": "list" as const,
      "aria-expanded": open,
      "aria-controls": listId,
      "aria-activedescendant":
        open && matches[active] ? `${listId}-${active}` : undefined,
    },
    list: open && (
      <div
        id={listId}
        role="listbox"
        aria-label={mention?.command ? "Commands" : "Foremen"}
        className="mention-list"
      >
        {matches.length === 0 ? (
          <p className="mention-empty">
            {mention?.command
              ? `No command matches /${mention.query}`
              : `No factory matches @${mention?.query}`}
          </p>
        ) : (
          matches.map((match, index) => (
            <Fragment key={match.key}>
              {/* biome-ignore lint/a11y/useFocusableInteractive: The textarea keeps focus; aria-activedescendant points here. */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: Arrows, Enter and Tab on the textarea choose it. */}
              <div
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                className="mention-option"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(match.key)}
              >
                {match.name !== undefined && match.color !== undefined && (
                  <FactoryAvatar name={match.name} color={match.color} />
                )}
                <span className="mention-name">{match.label}</span>
                <span className="mention-harness">{match.about}</span>
              </div>
            </Fragment>
          ))
        )}
      </div>
    ),
  };
}
