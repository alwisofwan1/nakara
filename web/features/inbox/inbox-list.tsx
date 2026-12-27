import { Link } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import type {
  InboxEntryDto,
  InboxKind,
  ThreadItemDto,
} from "../../../src/web/api.ts";
import { usePhone } from "../../app/phone";
import { useFactories } from "../../app/factory";
import { Icon } from "../../ui/icons";
import { TONE_FILL } from "../../ui/tone";
import { isLive } from "../item/links";
import { plainLine, STAGE } from "../threads/threads";

/** What each kind of entry is called on its tag and its filter pill. */
export const KIND: Record<InboxKind, { tag: string; pill: string }> = {
  spec: { tag: "Spec to approve", pill: "Specs" },
  question: { tag: "Question", pill: "Questions" },
  pr: { tag: "Ready to merge", pill: "Merge" },
  failed: { tag: "Paused", pill: "Paused" },
};

export function age(iso: string): string {
  const minutes = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${Math.floor(minutes)}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

/** A group of the list under its small uppercase label. */
export function Group({
  label,
  dot,
  children,
}: {
  label: string;
  /** The dot's fill class. */
  dot: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="inbox-group" aria-labelledby={id}>
      <h2 id={id} className="inbox-group-label">
        <span className={`inbox-group-dot ${dot}`} aria-hidden="true" />
        {label}
      </h2>
      {children}
    </section>
  );
}

/** Done rows behind a fold, closed by default. */
export function DoneFold({
  items,
  selected,
}: {
  items: { item: ThreadItemDto; factory: string }[];
  selected: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="inbox-group" aria-label="Done">
      <button
        type="button"
        className="inbox-fold"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <Icon name="chevron-down" className="inbox-fold-chevron size-icon-sm" />
        Done · {items.length}
      </button>
      <div id={id} hidden={!open}>
        {open && (
          <RowList label="Done">
            {items.map(({ item, factory }) => (
              <ItemRow
                key={item.id}
                item={item}
                factory={factory}
                selected={item.id === selected}
                done
              />
            ))}
          </RowList>
        )}
      </div>
    </section>
  );
}

export function RowList({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <ul className="inbox-rows" aria-label={label}>
      {children}
    </ul>
  );
}

/** A line under a group with nothing in it. */
export function Note({
  check,
  children,
}: {
  check?: boolean;
  children: ReactNode;
}) {
  return (
    <p className="inbox-note">
      {check && <Icon name="check" className="size-icon-rail text-ok" />}
      <span>{children}</span>
    </p>
  );
}

export function EntryRow({
  entry,
  selected,
}: {
  entry: InboxEntryDto;
  selected: boolean;
}) {
  return (
    <Row
      id={entry.itemId}
      factory={entry.factory}
      title={entry.title}
      at={entry.at}
      selected={selected}
      tag={
        <span className="inbox-tag inbox-tag-attention">
          {entry.kind === "failed" ? entry.label : KIND[entry.kind].tag}
        </span>
      }
      preview={plainLine(entry.summary.split("\n", 1)[0] ?? "")}
    />
  );
}

export function ItemRow({
  item,
  factory,
  selected,
  done,
}: {
  item: ThreadItemDto;
  factory: string;
  selected: boolean;
  done?: boolean;
}) {
  const stage = STAGE[item.stage];
  return (
    <Row
      id={item.id}
      factory={factory}
      title={item.title}
      at={item.updatedAt}
      selected={selected}
      done={done}
      tag={
        // A done row says only what it was; its stage is "Complete".
        !done && (
          <span className="inbox-tag">
            <span
              className={`thread-stage-dot ${TONE_FILL[stage.tone]}`}
              data-live={isLive(item.agent) || undefined}
              aria-hidden="true"
            />
            {stage.label}
            {isLive(item.agent) && (
              <span className="sr-only">, {item.agent.name} running</span>
            )}
          </span>
        )
      }
      preview={plainLine(item.thread.requestLine ?? "")}
    />
  );
}

function Row({
  id,
  factory: slug,
  title,
  at,
  selected,
  done,
  tag,
  preview,
}: {
  id: number;
  factory: string;
  title: string;
  at: string;
  selected: boolean;
  done?: boolean;
  tag: ReactNode;
  preview: string;
}) {
  const factory = useFactories().find((f) => f.slug === slug);
  const name = factory?.name ?? slug;
  const phone = usePhone();
  return (
    <li>
      <Link
        id={`inbox-${id}`}
        // A phone opens the thread itself, in its channel.
        {...(phone
          ? { to: "/f/$slug/threads", params: { slug }, search: { item: id } }
          : {
              to: "/inbox",
              search: (prev) => ({ ...prev, item: id }),
              resetScroll: false,
            })}
        className="inbox-row"
        // The router marks the selected row: aria-current="page" for its URL.
        data-selected={selected || undefined}
        data-done={done || undefined}
      >
        <span
          className="inbox-row-tile"
          // A done row's tile is faint; otherwise the factory's stored colour.
          style={
            !done && factory?.avatarColor
              ? { backgroundColor: factory.avatarColor }
              : undefined
          }
          aria-hidden="true"
        >
          {name.trim().charAt(0).toUpperCase() || "?"}
        </span>
        <span className="inbox-row-main">
          <span className="inbox-row-top">
            <span className="truncate">#{slug}</span>
            <span className="font-mono">#{id}</span>
            <time dateTime={at} title={at}>
              {age(at)}
            </time>
          </span>
          <span className="inbox-row-title">{title}</span>
          {(tag || preview) && (
            <span className="inbox-row-sub">
              {tag}
              {preview && <span className="inbox-row-preview">{preview}</span>}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}
