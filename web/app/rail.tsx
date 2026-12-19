import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { runsQuery, setupQuery, statusQuery, unreadQuery } from "../lib/api";
import { Icon, type IconName } from "../ui/icons";
import { useTheme } from "./theme";

/**
 * One rail destination: a tile over a caption. The count or dot beside it is
 * its description, so the link's name stays the page's name.
 */
function RailLink({
  to,
  icon,
  label,
  note,
  mark,
  onNavigate,
}: {
  to: "/home" | "/inbox" | "/runs" | "/setup";
  icon: IconName;
  label: string;
  /** What the mark says, read after the name ("3 waiting"). */
  note?: string | undefined;
  mark?: ReactNode;
  onNavigate?: (() => void) | undefined;
}) {
  const noteId = useId();
  return (
    <Link
      className="rail-item"
      to={to}
      activeOptions={{ includeSearch: false }}
      activeProps={{ "aria-current": "page" }}
      aria-describedby={note ? noteId : undefined}
      onClick={onNavigate}
    >
      <span className="rail-tile">
        <Icon name={icon} className="size-icon-rail" />
        {note && mark}
      </span>
      {label}
      {note && (
        <span id={noteId} hidden>
          {note}
        </span>
      )}
    </Link>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="rail-button"
      aria-label={`Switch to ${next} theme`}
      title={`${next === "dark" ? "Dark" : "Light"} theme`}
      onClick={() => setTheme(next)}
    >
      <Icon
        name={theme === "dark" ? "sun" : "moon"}
        className="size-icon-rail"
      />
    </button>
  );
}

/** The workspace's pages, New work, the theme switch and the Operator. */
export function Rail({
  onNewWork,
  onNavigate,
}: {
  onNewWork: () => void;
  onNavigate?: () => void;
}) {
  const status = useQuery(statusQuery).data;
  // As the Runs page's Running filter counts them, foreman runs included.
  const live = useQuery(runsQuery({ status: "running" })).data;
  // The Setup page's checks run Docker on the server, so the rail asks once
  // per load and then at most every five minutes; the Setup page itself
  // always checks afresh.
  const setup = useQuery({
    ...setupQuery,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  }).data;
  const waiting = status?.inbox ?? 0;
  const unreadHome = useQuery(unreadQuery).data?.home ?? 0;
  const running = live?.runs.length ?? 0;
  const failing = setup?.counts.fail ?? 0;
  return (
    <nav className="rail" aria-label="Main">
      <Link
        className="rail-logo"
        to="/"
        aria-label="Nakara"
        title="Nakara"
        onClick={onNavigate}
      >
        <Icon name="logo" className="size-icon-rail" />
      </Link>
      <RailLink
        to="/home"
        icon="home"
        label="Home"
        note={
          unreadHome
            ? `${unreadHome} unread ${unreadHome === 1 ? "conversation" : "conversations"}`
            : undefined
        }
        mark={<span className="rail-dot rail-dot-unread" aria-hidden="true" />}
        onNavigate={onNavigate}
      />
      <RailLink
        to="/inbox"
        icon="inbox"
        label="Inbox"
        note={waiting ? `${waiting} waiting` : undefined}
        mark={
          <span className="rail-badge" aria-hidden="true">
            {waiting}
          </span>
        }
        onNavigate={onNavigate}
      />
      <RailLink
        to="/runs"
        icon="play"
        label="Runs"
        note={running ? `${running} running` : undefined}
        mark={
          <span className="rail-badge rail-badge-live" aria-hidden="true">
            {running}
          </span>
        }
        onNavigate={onNavigate}
      />
      <RailLink
        to="/setup"
        icon="wrench"
        label="Setup"
        note={
          failing
            ? `${failing} ${failing === 1 ? "check fails" : "checks fail"}`
            : undefined
        }
        mark={<span className="rail-dot" aria-hidden="true" />}
        onNavigate={onNavigate}
      />
      <span className="flex-1" />
      <button
        type="button"
        className="rail-button"
        aria-label="New work"
        title="New work"
        onClick={onNewWork}
      >
        <Icon name="plus" className="size-icon-rail" />
      </button>
      <ThemeToggle />
      {/* Nakara has one Operator: whoever holds the token. */}
      <span className="rail-operator" title="Operator">
        <span aria-hidden="true">OP</span>
        <span className="sr-only">Operator</span>
      </span>
    </nav>
  );
}
