import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { useId, useRef } from "react";
import { statusQuery } from "../lib/api";
import { Icon, type IconName } from "../ui/icons";
import { useOpenPalette } from "./palette";
import { useDocked } from "./phone";
import { navCount } from "./phone-layout";

const PAGES: {
  to: "/home" | "/inbox" | "/home/activity";
  icon: IconName;
  label: string;
}[] = [
  { to: "/home", icon: "home", label: "Home" },
  { to: "/inbox", icon: "inbox", label: "Needs you" },
  { to: "/home/activity", icon: "chart", label: "Activity" },
];

/**
 * A phone's way around: Home, Needs you and Activity in one pill, and Search
 * beside it. The current page's ground slides to it. Only what waits on the
 * Operator is counted.
 */
export function BottomNav() {
  const waiting = navCount(useQuery(statusQuery).data?.inbox);
  const search = useOpenPalette();
  const current = useMatchRoute();
  const noteId = useId();
  const at = PAGES.findIndex(({ to }) => Boolean(current({ to })));
  const dock = useRef<HTMLDivElement>(null);
  useDocked(dock);
  return (
    <div className="bottom-nav-dock" ref={dock}>
      <nav className="bottom-nav" aria-label="Main">
        <span
          className="bottom-nav-pill"
          data-at={at < 0 ? undefined : at}
          aria-hidden="true"
        />
        {PAGES.map(({ to, icon, label }) => {
          const count = to === "/inbox" ? waiting : undefined;
          return (
            <Link
              key={to}
              to={to}
              activeOptions={{ exact: true, includeSearch: false }}
              className="bottom-nav-item"
              aria-describedby={count ? noteId : undefined}
            >
              <Icon name={icon} className="size-avatar" />
              <span className="bottom-nav-label">{label}</span>
              {count && (
                <>
                  <span className="bottom-nav-count" aria-hidden="true">
                    {count}
                  </span>
                  <span id={noteId} hidden>
                    {count} waiting
                  </span>
                </>
              )}
            </Link>
          );
        })}
      </nav>
      <button
        type="button"
        className="bottom-nav-search"
        aria-label="Search or jump to"
        onClick={search}
      >
        <Icon name="search" className="size-avatar" />
      </button>
    </div>
  );
}
