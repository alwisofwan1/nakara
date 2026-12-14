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
import { mentionAt } from "../item/composer";

/**
 * `@factory` mentions for a Conversation composer (#147): typing `@` offers
 * the factories' Foremen; arrows move, Enter or Tab picks, Escape closes,
 * and the textarea keeps focus throughout (aria-activedescendant).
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
  const matches = mention
    ? factories.filter(
        (f) =>
          f.slug.toLowerCase().includes(query) ||
          f.name.toLowerCase().includes(query),
      )
    : [];
  const open = mention !== null;

  const track = (value: string, caret: number) => {
    const next = mentionAt(value, caret);
    if (next?.query !== mention?.query || !next !== !mention) setActive(0);
    setMention(next);
  };
  const choose = (slug: string) => {
    if (!mention) return;
    const caret = mention.start + 1 + mention.query.length;
    const inserted = `@${slug} `;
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
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const factory = matches[active];
      if (factory) choose(factory.slug);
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
        aria-label="Foremen"
        className="mention-list"
      >
        {matches.length === 0 ? (
          <p className="mention-empty">No factory matches @{mention?.query}</p>
        ) : (
          matches.map((factory, index) => (
            <Fragment key={factory.slug}>
              {/* biome-ignore lint/a11y/useFocusableInteractive: The textarea keeps focus; aria-activedescendant points here. */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: Arrows, Enter and Tab on the textarea choose it. */}
              <div
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                className="mention-option"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(factory.slug)}
              >
                <FactoryAvatar
                  name={factory.name}
                  color={factory.avatarColor}
                />
                <span className="mention-name">@{factory.slug}</span>
                <span className="mention-harness">
                  Foreman of {factory.name}
                </span>
              </div>
            </Fragment>
          ))
        )}
      </div>
    ),
  };
}
