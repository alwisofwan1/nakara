import { Link, useMatchRoute } from "@tanstack/react-router";
import { useRef } from "react";
import { Icon, type IconName } from "../ui/icons";
import { useChannelCounts } from "./channel-header";
import { useDocked } from "./phone";
import { navCount } from "./phone-layout";

const PAGES: {
  to:
    | "/f/$slug/threads"
    | "/f/$slug/activity"
    | "/f/$slug/agents"
    | "/f/$slug/automations";
  icon: IconName;
  label: string;
  count?: "open" | "agents" | "automations";
}[] = [
  {
    to: "/f/$slug/threads",
    icon: "message-square",
    label: "Threads",
    count: "open",
  },
  { to: "/f/$slug/activity", icon: "chart", label: "Activity" },
  { to: "/f/$slug/agents", icon: "bot", label: "Agents", count: "agents" },
  {
    to: "/f/$slug/automations",
    icon: "zap",
    label: "Automations",
    count: "automations",
  },
];

/**
 * A factory's four daily pages at the foot of a phone (#43), in place of the
 * channel header's tabs. The current page is a pill that slides to it; a
 * Configure page marks none, its button in the header is marked instead.
 */
export function BottomNav({ slug }: { slug: string }) {
  const counts = useChannelCounts(slug);
  const current = useMatchRoute();
  const at = PAGES.findIndex(({ to }) =>
    Boolean(current({ to, params: { slug }, fuzzy: true })),
  );
  const dock = useRef<HTMLDivElement>(null);
  useDocked(dock);
  return (
    <div className="bottom-nav-dock" ref={dock}>
      <nav className="bottom-nav" aria-label="Factory pages">
        <span
          className="bottom-nav-pill"
          data-at={at < 0 ? undefined : at}
          aria-hidden="true"
        />
        {PAGES.map(({ to, icon, label, count }) => {
          const shown = navCount(count && counts[count]);
          return (
            <Link
              key={to}
              to={to}
              params={{ slug }}
              className="bottom-nav-item"
            >
              <Icon name={icon} className="size-avatar" />
              <span className="bottom-nav-label">{label}</span>{" "}
              {shown && <span className="bottom-nav-count">{shown}</span>}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
