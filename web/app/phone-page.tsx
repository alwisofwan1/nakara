import { useQueryClient } from "@tanstack/react-query";
import {
  type AnyRouter,
  type ErrorComponentProps,
  useRouter,
} from "@tanstack/react-router";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Icon, type IconName } from "../ui/icons";
import { useDocked } from "./phone";
import {
  forgetPage,
  headTags,
  lastFailure,
  leftPage,
} from "./phone-page-state";

/**
 * The top of a phone's page, on the violet field under the header (#44): a
 * small label with at most one action, a main line and a note. An absent or
 * empty part takes no room (phone-pages.css).
 */
export function PhoneHead({
  label,
  back,
  main,
  note,
  action,
}: {
  label: string;
  /** Set on a page one tap deeper: the label is then this link, and `main` the h1. */
  back?: ReactNode;
  main?: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
}): ReactNode {
  const tags = headTags({ deeper: back !== undefined });
  return (
    <header className="phone-head">
      <div className="phone-head-row">
        <tags.top className="phone-head-label">{back ?? label}</tags.top>
        {action}
      </div>
      <div className="phone-head-body">
        <tags.main className="phone-head-main">{main}</tags.main>
        <div className="phone-head-note">{note}</div>
      </div>
    </header>
  );
}

/** The back link's content: an arrow and the page's name. */
export function BackLabel({ children }: { children: string }) {
  return (
    <>
      <Icon name="arrow-left" className="size-4" />
      {children}
    </>
  );
}

/**
 * An empty, failed or unmatched page (#44): a still drum, a title, one
 * sentence and at most one button.
 */
export function PhoneState({
  icon,
  title,
  children,
  action,
  failed = false,
}: {
  icon: IconName;
  title: string;
  children: ReactNode;
  action?: ReactNode;
  failed?: boolean;
}) {
  return (
    <section
      className="phone-state"
      aria-label={title}
      role={failed ? "alert" : undefined}
      data-failed={failed || undefined}
    >
      <span className="phone-state-drum" aria-hidden="true">
        <Icon name={icon} className="size-avatar" />
      </span>
      <h2 className="phone-state-title">{title}</h2>
      <p className="phone-state-text">{children}</p>
      {action}
    </section>
  );
}

/** A page that failed to load: why, and one button that asks again. */
export function PhoneFailure({
  title,
  error,
  label = "Try again",
  trying,
  onRetry,
}: {
  title: string;
  error: Error | null;
  label?: string;
  trying: boolean;
  onRetry: () => void;
}) {
  return (
    <PhoneState
      icon="x"
      title={title}
      failed
      action={
        <button
          type="button"
          className="primary"
          disabled={trying}
          onClick={onRetry}
        >
          {trying ? "Trying…" : label}
        </button>
      }
    >
      {error?.message || "Unknown error"}
    </PhoneState>
  );
}

/**
 * A query's failure until its data is there: the query itself forgets its
 * error while it asks again, on a tap or by itself, and the page would fall
 * back to loading.
 */
export function useFailure(query: {
  data: unknown;
  error: Error | null;
  refetch: () => Promise<unknown>;
}) {
  const [last, setLast] = useState<Error | null>(null);
  const [trying, setTrying] = useState(false);
  const error = lastFailure({ ...query, last });
  if (error !== last) setLast(error);
  return {
    error,
    trying,
    retry: () => {
      setTrying(true);
      void query.refetch().finally(() => setTrying(false));
    },
  };
}

/** Rows in place of a list that still loads. They do not move. */
export function PhoneSkeleton() {
  return (
    <ul className="phone-skeleton" aria-hidden="true">
      {["a", "b", "c", "d", "e"].map((row) => (
        <li key={row} className="phone-item">
          <span className="phone-disc" />
          <span className="phone-skeleton-lines" />
        </li>
      ))}
    </ul>
  );
}

/** The head and placeholder rows of a page whose loader still waits. */
export function PhonePending({
  label,
  back,
}: {
  label: string;
  back?: ReactNode;
}) {
  return (
    <section className="phone-page">
      <PhoneHead
        label={label}
        back={back}
        main={<span role="status">Loading…</span>}
      />
      <div className="phone-body">
        <PhoneSkeleton />
      </div>
    </section>
  );
}

/**
 * A page whose loader failed. It asks again by itself, so the button says so
 * until the answer is there; the route then starts over with the data.
 */
export function PhoneRouteError({
  label,
  back,
  title,
  error,
  load,
}: {
  label: string;
  back?: ReactNode;
  title: string;
  error: ErrorComponentProps["error"];
  /** Asks for the page's data again, into the cache its loader reads. */
  load: (client: ReturnType<typeof useQueryClient>) => Promise<unknown>;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const [trying, setTrying] = useState(false);
  const [latest, setLatest] = useState(error as Error);
  const retry = () => {
    setTrying(true);
    void load(client)
      .then(
        () => router.invalidate(),
        (error: Error) => setLatest(error),
      )
      .finally(() => setTrying(false));
  };
  return (
    <section className="phone-page">
      <PhoneHead label={label} back={back} />
      <div className="phone-body">
        <PhoneFailure
          title={title}
          error={latest}
          trying={trying}
          onRetry={retry}
        />
      </div>
    </section>
  );
}

/** What is unsaved, docked over the navigation or the keyboard. */
export function SaveBar({
  saving,
  disabled,
  onDiscard,
  onSave,
}: {
  saving: boolean;
  disabled: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  useDocked(bar);
  return (
    <section ref={bar} className="phone-save-bar" aria-label="Unsaved changes">
      <p className="phone-save-text">Unsaved changes</p>
      <button
        type="button"
        className="ghost"
        disabled={saving}
        onClick={onDiscard}
      >
        Discard
      </button>
      <button
        type="button"
        className="primary"
        disabled={disabled || saving}
        onClick={onSave}
      >
        {saving ? "Saving…" : "Save changes"}
      </button>
    </section>
  );
}

/**
 * Scroll the page to where it was. The router and the browser still place a
 * page they go back to themselves, after this render: then once more.
 */
export function scrollBack(router: AnyRouter, scrollY: number): () => void {
  const place = () => window.scrollTo(0, scrollY);
  place();
  const frame = requestAnimationFrame(place);
  const { location, resolvedLocation } = router.state;
  const off =
    location.href === resolvedLocation?.href &&
    location.state.__TSR_key === resolvedLocation?.state.__TSR_key
      ? () => {}
      : router.subscribe("onRendered", () => {
          off();
          place();
        });
  return () => {
    cancelAnimationFrame(frame);
    off();
  };
}

/**
 * On a phone, bring a page back to where it was when one of its rows opened a
 * thread, once: as soon as its list is there.
 */
export function usePageReturn(
  slug: string,
  page: string,
  at: { phone: boolean; ready: boolean },
) {
  const router = useRouter();
  const due = at.phone && at.ready;
  useLayoutEffect(() => {
    if (!due) return;
    const view = leftPage(slug, page);
    if (!view) return;
    forgetPage(slug, page);
    return scrollBack(router, view.scrollY);
  }, [slug, page, due, router]);
}
