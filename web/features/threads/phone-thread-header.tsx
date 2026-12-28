import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { type ReactNode, useRef } from "react";
import { Health } from "../../app/health";
import { useOpenPalette } from "../../app/palette";
import { BackButton, useOpenNewWork } from "../../app/phone-bar";
import { Icon, type IconName } from "../../ui/icons";
import type { ThreadMenuEntry } from "./thread-menu";

const ENTRY: Record<ThreadMenuEntry, { icon: IconName; label: string }> = {
  rename: { icon: "pencil", label: "Rename" },
  archive: { icon: "archive", label: "Archive" },
  unarchive: { icon: "archive-restore", label: "Unarchive" },
  delete: { icon: "trash", label: "Delete permanently" },
  details: { icon: "info", label: "Details" },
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
  title,
  up,
  facts,
  entries,
  onSelect,
}: {
  title: string;
  /** Where Back leads when the thread was opened from a link. */
  up?: string | undefined;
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
  return (
    <header className="phone-header phone-thread-header">
      <BackButton up={up} />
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
