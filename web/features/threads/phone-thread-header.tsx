import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Link, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { Health } from "../../app/health";
import { useOpenPalette } from "../../app/palette";
import { useOpenNewWork } from "../../app/phone-header";
import { Icon, type IconName } from "../../ui/icons";
import { threadBack } from "./thread-back";
import type { ThreadMenuEntry } from "./thread-menu";

const ENTRY: Record<ThreadMenuEntry, { icon: IconName; label: string }> = {
  rename: { icon: "pencil", label: "Rename" },
  archive: { icon: "archive", label: "Archive" },
  unarchive: { icon: "archive-restore", label: "Unarchive" },
  delete: { icon: "trash", label: "Delete permanently" },
  details: { icon: "info", label: "Details" },
  "open-page": { icon: "square-arrow-out-up-right", label: "Open as a page" },
  cancel: { icon: "circle-stop", label: "Cancel" },
  search: { icon: "search", label: "Search" },
  "new-work": { icon: "plus", label: "New work" },
};

/**
 * An open thread's one header row on a phone (#43): back, its title, a line
 * of facts and the "⋯" menu, which holds every action the panel's bar has on
 * a desktop. The health button shows only while something is wrong.
 */
export function PhoneThreadHeader({
  slug,
  title,
  facts,
  entries,
  onSelect,
}: {
  /** The factory's slug; null for Home. */
  slug: string | null;
  title: string;
  facts: ReactNode;
  entries: readonly ThreadMenuEntry[];
  /** The thread's own actions; Search and New work are done here. */
  onSelect: (entry: ThreadMenuEntry) => void;
}) {
  const openPalette = useOpenPalette();
  const newWork = useOpenNewWork();
  // Rename, a dialog or the palette takes the focus: the menu keeps off it.
  const chosen = useRef(false);
  const select = (entry: ThreadMenuEntry) => {
    chosen.current = true;
    if (entry === "search") openPalette();
    else if (entry === "new-work") newWork();
    else onSelect(entry);
  };
  const from = useRouterState({ select: (s) => s.location.state.from });
  const search = useRouterState({ select: (s) => s.location.state.search });
  const { label, ...page } = threadBack({ from, search });
  const back = { className: "phone-button", resetScroll: false };
  const arrow = <Icon name="arrow-left" className="size-avatar" />;
  return (
    <header className="phone-header phone-thread-header">
      {slug === null ? (
        <Link to="/home" search={{}} aria-label="Back to Home" {...back}>
          {arrow}
        </Link>
      ) : (
        <Link {...page} params={{ slug }} aria-label={label} {...back}>
          {arrow}
        </Link>
      )}
      <div className="phone-header-text">
        <h1 className="phone-thread-title" title={title}>
          {title}
        </h1>
        <p className="phone-header-facts">{facts}</p>
      </div>
      <Health place="thread" />
      {entries.length > 0 && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            className="phone-button"
            aria-label="Thread menu"
            title="Thread menu"
          >
            <Icon name="ellipsis" className="size-avatar" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              className="menu phone-menu"
              onCloseAutoFocus={(event) => {
                if (chosen.current) event.preventDefault();
                chosen.current = false;
              }}
            >
              {entries.map((entry) => (
                <DropdownMenu.Item
                  key={entry}
                  className="menu-item menu-link"
                  onSelect={() => select(entry)}
                >
                  <Icon
                    name={ENTRY[entry].icon}
                    className="size-icon shrink-0 text-muted"
                  />
                  {ENTRY[entry].label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </header>
  );
}
