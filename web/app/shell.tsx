import { ResizeHandle, SIDEBAR } from "../ui/resize-handle";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useMatches,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { statusQuery } from "../lib/api";
import { backupStale, plural, relativeTime } from "../lib/format";
import { Decisions } from "./decisions";
import { PausedChip, useFactories } from "./factory";
import { Icon } from "../ui/icons";
import { ChannelHeader } from "./channel-header";
import { BottomNav } from "./bottom-nav";
import { rememberFactory } from "./last-factory";
import { Health } from "./health";
import { PALETTE_KEY, PaletteProvider, useOpenPalette } from "./palette";
import { Rail } from "./rail";
import { Sidebar } from "./sidebar";
import { PhoneBar } from "./phone-bar";
import { useAlertsHeight, useKeyboardOpen, usePhone } from "./phone";
import { type Place, phoneFrame, showBottomNav } from "./phone-nav";
import { useChangeEvents } from "./live-events";
import { NewWorkDialog } from "../features/new-work/newWork";
import { defaultFactory } from "./runtime";
import { Toaster } from "./toast";

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    title?: string;
  }
}
/** A breadcrumb step after the factory; `href` is a server path (the last step is the current page). */
export interface Crumb {
  label: string;
  href?: string;
}
/** A page's breadcrumb, and the factory it belongs to when its path has none. */
interface PageCrumbs {
  crumbs: Crumb[];
  factory?: string | undefined;
}
const CrumbsContext = createContext<(page: PageCrumbs | null) => void>(
  () => {},
);

/**
 * Set the header breadcrumb while the calling page is mounted. Item and run
 * pages have no factory in their path, so they name their item's factory.
 */
export function usePageCrumbs(crumbs: Crumb[], factory?: string) {
  const setCrumbs = useContext(CrumbsContext);
  const key = JSON.stringify({ crumbs, factory });
  useEffect(() => {
    setCrumbs(JSON.parse(key));
    return () => setCrumbs(null);
  }, [key, setCrumbs]);
}

/**
 * Factory-wide problems that would otherwise leave pages silently empty.
 * `slug` is the factory the page belongs to: another factory's broken
 * definition is not its news (the sidebar flags it), while pages without a
 * factory, like Home and the Inbox, show every one. Null while not yet known.
 */
function Warnings({ slug }: { slug: string | null | undefined }) {
  const { data } = useQuery(statusQuery);
  const factories = useFactories();
  // One broken definition stops only its own factory; the others keep running.
  const broken = (data?.factories ?? []).filter(
    (f) => !f.loaded && (slug === undefined || f.slug === slug),
  );
  const others = factories.length > 1;
  const alerts = useRef<HTMLDivElement>(null);
  useAlertsHeight(alerts);
  return (
    <div ref={alerts} className="shell-alerts">
      {broken.map(({ slug, errors }) => (
        <p key={slug} className="shell-alert" role="alert">
          {others
            ? `${factories.find((f) => f.slug === slug)?.name ?? slug} has no valid definition loaded (${plural(errors, "error")}); the other factories keep running.`
            : "No valid factory definition is loaded."}{" "}
          See{" "}
          <Link to="/f/$slug/definition" params={{ slug }}>
            Definition
          </Link>
          .
        </p>
      ))}
      {data && backupStale(data.backup) && (
        <p className="shell-alert" role="alert">
          {data.backup.at
            ? `The last backup is from ${relativeTime(data.backup.at)}, older than twice the ${data.backup.intervalHours} h interval.`
            : "No backup of the database exists yet."}{" "}
          See the server log.
        </p>
      )}
      {data?.github?.error && (
        <p className="shell-alert" role="alert">
          GitHub polling: {data.github.error}
        </p>
      )}
    </div>
  );
}

/** The top bar's way into the palette. */
function SearchButton() {
  const open = useOpenPalette();
  return (
    <div className="top-bar-search">
      <button
        type="button"
        className="search-button"
        aria-label="Search or jump to"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={open}
      >
        <Icon name="search" className="size-icon-sm shrink-0" />
        <span className="search-label">Search Nakara</span>
        <kbd className="kbd search-kbd">{PALETTE_KEY}</kbd>
      </button>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [page, setPage] = useState<PageCrumbs | null>(null);
  const crumbs = page?.crumbs ?? null;
  const newWork = useSearch({ from: "__root__" }).new === 1;
  // Item and run pages have no factory in their path; they name their item's
  // factory, and other pages without one show the first factory.
  const { slug: routeSlug, itemId, runId } = useParams({ strict: false });
  const slug = routeSlug ?? page?.factory;
  const factories = useFactories();
  const factory = factories.find((f) => f.slug === slug) ?? defaultFactory;
  // A factory's own pages carry its channel header instead of a breadcrumb.
  const channel = routeSlug
    ? factories.find((f) => f.slug === routeSlug)
    : undefined;
  useEffect(() => {
    if (slug) rememberFactory(slug);
  }, [slug]);
  const navigate = useNavigate();
  // Below the drawer breakpoint every page has the phone's frame: the bar at
  // the foot, or a header with Back (docs/specs/phone-redesign-3.md).
  const phone = usePhone();
  const setNewWork = (show: boolean) =>
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, new: show ? 1 : undefined }),
      // The dialog leaves the page's own state as it is (phone-page-state.ts).
      state: true,
      // On a phone Back leaves the page, never the dialog (phone-bar.tsx).
      replace: phone,
    });
  const title = useMatches({
    select: (matches) => matches.at(-1)?.staticData.title,
  });
  const trail = crumbs ?? [{ label: title ?? "Activity" }];
  // The page that is shown, not the one that still loads.
  const path = useMatches({ select: (matches) => matches.at(-1)?.pathname });
  const phoneAt = useMatches({
    select: (matches) => {
      const last = matches.at(-1);
      const search = (last?.search ?? {}) as Place["search"];
      const frame = phoneFrame({ pathname: last?.pathname ?? "/", search });
      // A thread brings its own header, but not where it could not load.
      const failed = matches.some(
        (m) => m.status === "error" || m.status === "notFound",
      );
      return failed && frame === "thread" ? "page" : frame;
    },
  });
  // Between the factory's Activity and the page: a run's Work Item.
  const owner = trail.length > 2 ? trail.at(-2) : undefined;
  const pageName =
    phone && path === "/inbox" ? "Needs you" : (trail.at(-1)?.label ?? "");
  const pageTitle = `${pageName} · ${factory.name} · Nakara`;
  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);
  useChangeEvents();
  const keyboard = useKeyboardOpen();
  const frame = phone ? phoneAt : undefined;
  return (
    <Toaster>
      <Decisions>
        <PaletteProvider>
          <div className="shell" data-phone={frame}>
            {frame === "page" && (
              <PhoneBar
                title={pageName}
                note={owner?.label ?? (slug && `#${slug}`)}
                up={owner?.href}
              />
            )}
            {!frame && (
              <header className="top-bar">
                <SearchButton />
                <Health />
              </header>
            )}
            <div className="desktop-rail">
              <Rail onNewWork={() => setNewWork(true)} />
            </div>
            <div className="frame">
              {/* The column runs the frame's height; the sidebar stays in view. */}
              <div className="sidebar-column">
                <aside className="sidebar desktop-sidebar" aria-label="Sidebar">
                  <Sidebar current={slug} />
                </aside>
                <ResizeHandle
                  size={SIDEBAR}
                  edge="right"
                  label="Resize the sidebar"
                />
              </div>
              <div className="workspace">
                {frame ? null : channel ? (
                  <ChannelHeader factory={channel} />
                ) : (
                  <header className="page-header">
                    <div className="header-title">
                      <nav className="breadcrumb" aria-label="Breadcrumb">
                        <Link
                          to="/f/$slug/threads"
                          params={{ slug: factory.slug }}
                          title={factory.description || undefined}
                        >
                          {factory.name}
                        </Link>
                        {trail.map((crumb, index, all) => (
                          <span
                            className="contents"
                            key={`${crumb.href ?? ""}:${crumb.label}`}
                          >
                            <span aria-hidden="true">/</span>
                            {crumb.href && index < all.length - 1 ? (
                              <Link to={crumb.href}>{crumb.label}</Link>
                            ) : (
                              <span aria-current="page">{crumb.label}</span>
                            )}
                          </span>
                        ))}
                      </nav>
                    </div>
                    {factory.paused && <PausedChip />}
                  </header>
                )}
                <main>
                  {/* Over the bar, Home says these itself: a row each, and the avatar.
                    Catch up holds one decision and nothing else. */}
                  {frame !== "home" && frame !== "tab" && frame !== "cards" && (
                    <Warnings
                      slug={slug ?? (itemId || runId ? null : undefined)}
                    />
                  )}
                  <CrumbsContext.Provider value={setPage}>
                    {children}
                  </CrumbsContext.Provider>
                </main>
              </div>
            </div>
            {frame && showBottomNav({ frame, keyboardOpen: keyboard }) && (
              <BottomNav />
            )}
            <NewWorkDialog
              slug={factory.slug}
              open={newWork}
              onOpenChange={setNewWork}
            />
          </div>
        </PaletteProvider>
      </Decisions>
    </Toaster>
  );
}
