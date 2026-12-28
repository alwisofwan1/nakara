import * as Dialog from "@radix-ui/react-dialog";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { activityQuery, agentsQuery, searchConversations } from "../lib/api";
import { Icon, type IconName } from "../ui/icons";
import { useFactories } from "./factory";
import { lastFactory } from "./last-factory";
import { usePhone } from "./phone";

const OpenPalette = createContext<() => void>(() => {});

/** Opens the "Search or jump to" palette. */
export const useOpenPalette = () => useContext(OpenPalette);

/** "⌘K" where the Command key is the habit, "Ctrl K" elsewhere. */
export const PALETTE_KEY =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.userAgent)
    ? "⌘K"
    : "Ctrl K";

interface Result {
  key: string;
  group:
    | "Ask"
    | "Recent"
    | "Factories"
    | "Work items"
    | "Conversations"
    | "Agents"
    | "Pages"
    | "Go to";
  icon: IconName;
  label: string;
  detail?: string;
  /** The URL clicking it anywhere else opens. */
  href: string;
  /** Extra text matched by the query. */
  terms?: string;
  /** The search params `href` opens with, such as the Conversation to show. */
  search?: Record<string, number>;
  /** Found by the server already: shown whatever the query (#183). */
  found?: boolean;
  /** The question this hands to the channel's composer. */
  ask?: string;
}

const PAGES: Result[] = [
  ["Inbox", "/inbox", "inbox"],
  ["Runs", "/runs", "play"],
  ["Setup", "/setup", "wrench"],
  ["Settings", "/settings", "sliders"],
  ["New factory", "/factories/new", "plus"],
].map(([label, href, icon]) => ({
  key: `page:${href}`,
  group: "Pages" as const,
  icon: icon as IconName,
  label: label as string,
  href: href as string,
}));

/** A phone's way to the pages: their names there, and no rail beside them. */
const PHONE_PAGES: Result[] = [
  ["Needs you", "/inbox", "inbox"],
  ["Activity", "/home/activity", "chart"],
  ["Runs", "/runs", "play"],
  ["Connectors", "/home/connectors", "link"],
  ["Settings", "/settings", "sliders"],
  ["Setup", "/setup", "wrench"],
  ["New factory", "/factories/new", "plus"],
].map(([label, href, icon]) => ({
  key: `page:${href}`,
  group: "Go to" as const,
  icon: icon as IconName,
  label: label as string,
  href: href as string,
}));

const GROUP_LIMIT = 6;

const itemResult = (
  item: { id: number; title: string },
  slug: string,
): Result => ({
  key: `item:${item.id}`,
  group: "Work items",
  icon: "file-text",
  label: item.title,
  detail: `#${item.id} · ${slug}`,
  href: `/items/${item.id}`,
  terms: `#${item.id}`,
});

/** The query once it has stood still for `ms`. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Conversation titles that hold the query, in every factory and Home,
 * archived ones included (#183): asked of the server once 2 characters
 * stand still for 150 ms.
 */
function useConversationHits(open: boolean, query: string): Result[] {
  const q = useSettled(query.trim(), 150);
  const { data } = useQuery({
    queryKey: ["conversation-search", q],
    queryFn: () => searchConversations(q),
    enabled: open && q.length >= 2,
    staleTime: 10_000,
  });
  return useMemo(
    () =>
      q.length < 2 || q !== query.trim()
        ? []
        : (data?.conversations ?? []).map((hit) => ({
            key: `conversation:${hit.id}`,
            group: "Conversations" as const,
            icon: "message-square" as const,
            label: hit.title,
            detail: [hit.factory === null ? "Home" : hit.factory]
              .concat(hit.archived ? ["Archived"] : [])
              .join(" · "),
            href: hit.factory === null ? "/home" : `/f/${hit.factory}/threads`,
            search: { conversation: hit.id },
            found: true,
          })),
    [data, q, query],
  );
}

function useResults(open: boolean, query: string, phone: boolean): Result[] {
  const factories = useFactories();
  // Loaded once the palette opens, from the pages' own queries.
  const items = useQueries({
    queries: factories.map((f) => ({
      ...activityQuery(f.slug),
      enabled: open,
    })),
  });
  const agents = useQueries({
    queries: factories.map((f) => ({ ...agentsQuery(f.slug), enabled: open })),
  });
  const conversations = useConversationHits(open, query);
  return useMemo(() => {
    const pages = phone ? PHONE_PAGES : PAGES;
    if (phone && !query.trim()) {
      // Before a word is typed: what moved last, and the pages. The factories
      // are on Home.
      const recent = factories
        .flatMap((f, index) =>
          (items[index]?.data?.items ?? []).map((item) => ({
            at: Date.parse(item.updatedAt),
            result: { ...itemResult(item, f.slug), group: "Recent" as const },
          })),
        )
        .sort((a, b) => b.at - a.at)
        .slice(0, GROUP_LIMIT);
      return [...recent.map(({ result }) => result), ...pages];
    }
    const all: Result[] = [];
    for (const f of factories)
      all.push({
        key: `factory:${f.slug}`,
        group: "Factories",
        icon: "hash",
        label: f.slug,
        detail: f.name,
        href: `/f/${f.slug}/threads`,
      });
    factories.forEach((f, index) => {
      for (const item of items[index]?.data?.items ?? [])
        all.push(itemResult(item, f.slug));
      for (const agent of agents[index]?.data ?? [])
        all.push({
          key: `agent:${f.slug}:${agent.name}`,
          group: "Agents",
          icon: "bot",
          label: agent.name,
          detail: f.slug,
          href: `/f/${f.slug}/agents/${agent.name}`,
        });
    });
    all.push(...pages);
    all.push(...conversations);

    const q = query.trim().toLowerCase();
    // A number ("#" optional) means that one item, not every id containing it.
    const id = /^#?(\d+)$/.exec(q)?.[1];
    const matches = id
      ? all.filter((r) => r.terms === `#${id}`)
      : q
        ? all.filter(
            (r) =>
              r.found ||
              [r.label, r.detail].some((text) =>
                text?.toLowerCase().includes(q),
              ),
          )
        : all;
    const counts = new Map<string, number>();
    const shown = matches.filter((r) => {
      const n = counts.get(r.group) ?? 0;
      counts.set(r.group, n + 1);
      return n < GROUP_LIMIT;
    });
    // An item number ("#" and digits) opens that item even when it is older than the lists hold.
    if (id && !shown.some((r) => r.key === `item:${id}`))
      shown.push({
        key: `item:${id}`,
        group: "Work items",
        icon: "file-text",
        label: `Open work item #${id}`,
        href: `/items/${id}`,
      });
    // A number is an item's, not a question.
    if (phone && !id) {
      const slug = lastFactory(factories);
      shown.push({
        key: "ask",
        group: "Ask",
        icon: "sparkles",
        label: `Ask the Foreman of #${slug}`,
        detail: query.trim(),
        href: `/f/${slug}/threads`,
        ask: query.trim(),
      });
    }
    const order = [
      "Ask",
      "Factories",
      "Work items",
      "Conversations",
      "Agents",
      "Pages",
      "Go to",
    ];
    return shown.sort(
      (a, b) => order.indexOf(a.group) - order.indexOf(b.group),
    );
  }, [factories, items, agents, conversations, query, phone]);
}

function Palette({
  open,
  onOpenChange,
  returnTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnTo: HTMLElement | null;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const phone = usePhone();
  const name = phone ? "Search or ask" : "Search or jump to";
  const results = useResults(open, query, phone);
  const navigate = useNavigate();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const optionId = (index: number) => `${listId}-${index}`;
  const current = Math.min(active, Math.max(results.length - 1, 0));

  const choose = (result: Result | undefined) => {
    if (!result) return;
    onOpenChange(false);
    void navigate({
      to: result.href,
      ...(result.search && { search: result.search }),
      ...(result.ask && { state: { ask: result.ask } }),
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      if (results.length)
        setActive((current + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(results[current]);
    }
  };
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open]);
  useEffect(() => {
    document
      .getElementById(optionId(current))
      ?.scrollIntoView({ block: "nearest" });
  });

  const field = (
    <div className="palette-search">
      <Icon name="search" className="size-icon-rail shrink-0" />
      <input
        ref={input}
        className="palette-input"
        role="combobox"
        aria-label={name}
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results.length ? optionId(current) : undefined}
        placeholder={
          phone
            ? "Search, or ask the Foreman"
            : "Factories, work items, agents, pages…"
        }
        enterKeyHint={phone ? "go" : undefined}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      {phone ? (
        query && (
          <button
            type="button"
            className="phone-button"
            aria-label="Clear"
            onClick={() => {
              setQuery("");
              setActive(0);
              input.current?.focus();
            }}
          >
            <Icon name="x" className="size-icon-rail" />
          </button>
        )
      ) : (
        <kbd className="kbd">Esc</kbd>
      )}
    </div>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="palette-scrim" />
        <Dialog.Content
          className="palette"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            // Not Close, which stands first on a phone.
            event.preventDefault();
            input.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            // Opened by a shortcut or another component's button, not a
            // Dialog.Trigger: give focus back to whatever had it.
            if (returnTo?.isConnected) {
              event.preventDefault();
              returnTo.focus();
            }
          }}
        >
          {phone ? (
            <header className="palette-head">
              <Dialog.Title className="phone-large-title">{name}</Dialog.Title>
              <Dialog.Close className="phone-button" aria-label="Close">
                <Icon name="x" className="size-avatar" />
              </Dialog.Close>
            </header>
          ) : (
            <Dialog.Title className="sr-only">{name}</Dialog.Title>
          )}
          {!phone && field}
          <div
            id={listId}
            role="listbox"
            aria-label="Results"
            className="palette-results"
            data-typed={query.trim() ? "" : undefined}
          >
            {results.length === 0 && (
              <p className="palette-empty">Nothing matches “{query}”.</p>
            )}
            {results.map((result, index) => (
              <ResultRow
                key={result.key}
                id={optionId(index)}
                result={result}
                heading={
                  index === 0 || results[index - 1]?.group !== result.group
                }
                active={index === current}
                onPoint={() => setActive(index)}
                onChoose={() => choose(result)}
              />
            ))}
          </div>
          {phone && field}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ResultRow({
  id,
  result,
  heading,
  active,
  onPoint,
  onChoose,
}: {
  id: string;
  result: Result;
  heading: boolean;
  active: boolean;
  onPoint: () => void;
  onChoose: () => void;
}) {
  return (
    <>
      {heading && result.group !== "Ask" && (
        <div className="palette-group" role="presentation">
          {result.group}
        </div>
      )}
      {/* biome-ignore lint/a11y/useFocusableInteractive: The input keeps focus; aria-activedescendant points here. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Arrows and Enter on the input choose it. */}
      <div
        id={id}
        role="option"
        aria-selected={active}
        className="palette-row"
        data-ask={result.ask ? "" : undefined}
        onMouseMove={onPoint}
        onClick={onChoose}
      >
        <span className="palette-icon" aria-hidden="true">
          <Icon name={result.icon} className="size-icon" />
        </span>
        <span className="min-w-0 flex-1 truncate">{result.label}</span>
        {result.detail && (
          <span className="palette-detail">{result.detail}</span>
        )}
      </div>
    </>
  );
}

const focused = () =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

/**
 * Holds the palette: ⌘K / Ctrl K anywhere, and the buttons that call
 * useOpenPalette(), open it. Radix returns focus to where it was.
 */
export function PaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [returnTo, setReturnTo] = useState<HTMLElement | null>(null);
  const show = useCallback(() => {
    setReturnTo(focused());
    setOpen(true);
  }, []);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        setOpen((was) => {
          if (!was) setReturnTo(focused());
          return !was;
        });
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return (
    <OpenPalette.Provider value={show}>
      {children}
      <Palette open={open} onOpenChange={setOpen} returnTo={returnTo} />
    </OpenPalette.Provider>
  );
}
