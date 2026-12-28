import {
  Link,
  useCanGoBack,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Icon } from "../ui/icons";
import { backTarget } from "./phone-nav";

/**
 * Open the New work dialog from anywhere under a phone's shell. It takes no
 * history entry: Back leaves the page, and never opens the dialog again.
 */
export function useOpenNewWork() {
  const navigate = useNavigate();
  return () =>
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, new: 1 }),
      // What the entry holds stays (phone-page-state.ts): an open pane.
      state: true,
      replace: true,
    });
}

/**
 * Leave a page: back in the history, or up from a page opened by a link: to
 * `up`, such as a Work Item's channel, or to where its URL leads.
 */
export function useBack(up?: string): { href: string; back: () => void } {
  const canGoBack = useCanGoBack();
  const router = useRouter();
  const parent = useRouterState({
    select: ({ location }) => backTarget(location),
  });
  const target = up ?? parent;
  const href = router.buildLocation({ to: target }).publicHref;
  return {
    href,
    back: () =>
      canGoBack
        ? router.history.back()
        : void router.navigate({ to: target, replace: true }),
  };
}

export function BackButton({ up }: { up?: string | undefined }) {
  const { href, back } = useBack(up);
  return (
    <a
      href={href}
      className="phone-button"
      aria-label="Back"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        back();
      }}
    >
      <Icon name="arrow-left" className="size-avatar" />
    </a>
  );
}

/**
 * The header of a page that is not over the bar: Back, and where it is. With
 * `up`, the name leads to what the page belongs to, as a run to its Work Item.
 */
export function PhoneBar({
  title,
  note,
  up,
}: {
  title: ReactNode;
  note?: ReactNode;
  up?: string | undefined;
}) {
  const text = (
    <>
      <p className="phone-title">{title}</p>
      {note && <p className="phone-header-facts">{note}</p>}
    </>
  );
  return (
    <header className="phone-header">
      <BackButton />
      {up ? (
        <Link to={up} className="phone-header-text">
          {text}
        </Link>
      ) : (
        <div className="phone-header-text">{text}</div>
      )}
    </header>
  );
}
