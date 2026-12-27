import * as Dialog from "@radix-ui/react-dialog";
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
import { PausedChip, useFactories } from "./factory";
import { Icon } from "../ui/icons";
import { ChannelHeader } from "./channel-header";
import { BottomNav } from "./bottom-nav";
import { Health } from "./health";
import { PALETTE_KEY, PaletteProvider, useOpenPalette } from "./palette";
import { Rail } from "./rail";
import { Sidebar } from "./sidebar";
import { PhoneHeader } from "./phone-header";
import { useAlertsHeight, useKeyboardOpen, usePhone } from "./phone";
import { showBottomNav } from "./phone-layout";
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

/** The top bar's way into the palette; an icon on a phone. */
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

/** Whether a thread is open beside the Threads feed or Home's. */
const useThreadOpen = () => {
  const { item, conversation } = useSearch({ strict: false }) as {
    item?: number;
    conversation?: number;
  };
  const feed = useMatches({
    select: (matches) =>
      matches.some(
        ({ routeId }) => routeId === "/f/$slug/threads" || routeId === "/home",
      ),
  });
  return feed && (item ?? conversation) !== undefined;
};

export function Shell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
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
  const navigate = useNavigate();
  const setNewWork = (show: boolean) =>
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, new: show ? 1 : undefined }),
      // The dialog leaves the page's own state as it is (phone-page-state.ts).
      state: true,
    });
  const title = useMatches({
    select: (matches) => matches.at(-1)?.staticData.title,
  });
  const trail = crumbs ?? [{ label: title ?? "Activity" }];
  const pageTitle = `${trail.at(-1)?.label} · ${factory.name} · Nakara`;
  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);
  useChangeEvents();
  // Below the drawer breakpoint a factory's pages have the phone layout (#43):
  // one header and a bottom navigation, or an open thread that fills the
  // screen, at Home too. Other pages keep the top bar.
  const phone = usePhone();
  const threadOpen = useThreadOpen();
  const keyboard = useKeyboardOpen();
  const fullThread = phone && threadOpen;
  const phoneChannel = phone && !threadOpen ? channel : undefined;
  // Wide enough for the rail, the menu button goes and its drawer closes.
  useEffect(() => {
    if (!phone) setOpen(false);
  }, [phone]);
  const drawer = (className: string) => (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={className} aria-label="Open navigation menu">
        <Icon
          name="menu"
          className={phoneChannel ? "size-avatar" : "size-icon-rail"}
        />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="menu-overlay" />
        <Dialog.Content className="mobile-drawer" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">Navigation</Dialog.Title>
          <Rail
            onNewWork={() => {
              setOpen(false);
              setNewWork(true);
            }}
            onNavigate={() => setOpen(false)}
          />
          <div className="sidebar mobile-sidebar">
            <Dialog.Close className="ghost close-menu">Close menu</Dialog.Close>
            <Sidebar current={slug} onNavigate={() => setOpen(false)} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
  return (
    <Toaster>
      <PaletteProvider>
        <div
          className="shell"
          data-phone={
            fullThread ? "thread" : phoneChannel ? "channel" : undefined
          }
        >
          {phoneChannel ? (
            <PhoneHeader factory={phoneChannel} menu={drawer("phone-button")} />
          ) : (
            !fullThread && (
              <header className="top-bar">
                {drawer("top-bar-button menu-button")}
                <SearchButton />
                <button
                  type="button"
                  className="top-bar-button new-work"
                  aria-label="New work"
                  title="New work"
                  onClick={() => setNewWork(true)}
                >
                  <Icon name="plus" className="size-icon-rail" />
                </button>
                <Health />
              </header>
            )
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
              {phoneChannel || fullThread ? null : channel ? (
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
                <Warnings slug={slug ?? (itemId || runId ? null : undefined)} />
                <CrumbsContext.Provider value={setPage}>
                  {children}
                </CrumbsContext.Provider>
              </main>
            </div>
          </div>
          {channel &&
            showBottomNav({
              factoryPage: phone,
              threadOpen,
              keyboardOpen: keyboard,
            }) && <BottomNav slug={channel.slug} />}
          <NewWorkDialog
            slug={factory.slug}
            open={newWork}
            onOpenChange={setNewWork}
          />
        </div>
      </PaletteProvider>
    </Toaster>
  );
}
