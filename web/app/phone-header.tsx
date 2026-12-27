import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { FactoryDto } from "../../src/web/api.ts";
import { Icon } from "../ui/icons";
import { ConfigureMenu, useChannelCounts } from "./channel-header";
import { Health } from "./health";
import { useOpenPalette } from "./palette";

/** Open the New work dialog from anywhere under the shell. */
export function useOpenNewWork() {
  const navigate = useNavigate();
  return () =>
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, new: 1 }),
      // What the entry holds stays (phone-page-state.ts): an open pane, a way back.
      state: true,
    });
}

/**
 * A factory page's one header row on a phone (#43), on the violet field: the
 * menu, the factory, search, Configure, New work and health. The pages
 * themselves are the bottom navigation.
 */
export function PhoneHeader({
  factory,
  menu,
}: {
  factory: FactoryDto;
  /** The button that opens the navigation drawer. */
  menu: ReactNode;
}) {
  const { slug } = factory;
  const { connectors, problems } = useChannelCounts(slug);
  const search = useOpenPalette();
  const newWork = useOpenNewWork();
  return (
    <header className="phone-header">
      {menu}
      <div className="phone-header-text">
        <h2
          className="phone-factory"
          title={
            factory.description
              ? `${factory.name}: ${factory.description}`
              : factory.name
          }
        >
          {slug}
        </h2>
        {factory.paused && (
          <p
            className="phone-header-facts"
            title="Paused: new Work Items wait in Intake until you resume."
          >
            Paused
          </p>
        )}
      </div>
      <button
        type="button"
        className="phone-button"
        aria-label="Search or jump to"
        onClick={search}
      >
        <Icon name="search" className="size-avatar" />
      </button>
      <ConfigureMenu
        slug={slug}
        connectors={connectors}
        problems={problems}
        phone
      />
      <button
        type="button"
        className="phone-new-work"
        aria-label="New work"
        title="New work"
        onClick={newWork}
      >
        <Icon name="plus" className="size-avatar" />
      </button>
      <Health place="phone" />
    </header>
  );
}
