import { useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** Scroll the page to its foot, where a chat-order feed's newest post sits. */
export const toBottom = (smooth = false) =>
  window.scrollTo({
    top: document.documentElement.scrollHeight,
    behavior:
      smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "smooth"
        : "auto",
  });

/** Whether the page sits at its foot, give or take a few pixels. */
const atFoot = () =>
  document.documentElement.scrollHeight - window.innerHeight - window.scrollY <=
  8;

export interface BottomAnchor {
  /** Something new landed below the view while the Operator was scrolled up. */
  newBelow: boolean;
  /** Take the view to the newest post and hold it there again. */
  jump: () => void;
  /**
   * Make a change that grows or shrinks the page (a Done row opening) while
   * `element` stays where it is on screen, so what is being read does not move.
   */
  keepInPlace: (element: Element | null, change: () => void) => void;
}

/**
 * Keep a chat-order feed (#230) at its newest post. The page opens at its
 * foot, before paint once `ready`, and again whenever `view` changes (a
 * filter); while it is there, the feed growing (posts and fonts loading, a
 * new post) keeps it there. Scrolling up by hand lets go, and a post whose
 * key is new then sets `newBelow`; coming back to the foot holds again. Not
 * while `selected`: a selected post is brought into view instead. The router
 * puts a newly rendered page at the top, a redirect twice, so the foot is set
 * again once it has.
 */
export function useStickToBottom(
  ready: boolean,
  view: unknown,
  selected: boolean,
  keys: readonly string[],
): BottomAnchor {
  const router = useRouter();
  const [newBelow, setNewBelow] = useState(false);
  const hold = useRef({
    stick: true,
    ready,
    selected,
    held: false,
    // Smooth-scrolling down from New activity: its own scroll events do not
    // let go, and the page growing meanwhile is followed.
    jumping: false,
  });
  hold.current.ready = ready;
  hold.current.selected = selected;
  const seen = useRef<{ view: unknown } | null>(null);
  useLayoutEffect(() => {
    if (!ready || seen.current?.view === view) return;
    seen.current = { view };
    hold.current.stick = !selected;
    setNewBelow(false);
    if (!selected) toBottom();
  });

  // A post the feed has not shown before, while the Operator reads above.
  const known = useRef<ReadonlySet<string> | null>(null);
  const signature = keys.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keys change with their signature.
  useEffect(() => {
    if (!ready) return;
    const was = known.current;
    known.current = new Set(keys);
    if (was && !hold.current.stick && keys.some((key) => !was.has(key)))
      setNewBelow(true);
  }, [ready, signature]);
  // A new filter is a new list, not new activity.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a new view only.
  useEffect(() => {
    known.current = null;
  }, [view]);

  useEffect(() => {
    // Where the last scroll left the page, its own included.
    let last = window.scrollY;
    const keep = () => {
      const now = hold.current;
      if (now.ready && now.stick && !now.selected && !now.held) {
        toBottom(now.jumping);
        last = window.scrollY;
      }
    };
    // Only the Operator scrolling up lets go. The page's own scrolls go down,
    // and one can be told only after the page has grown past it.
    let byHand = false;
    const hand = () => {
      byHand = true;
      hold.current.jumping = false;
    };
    const scrolled = () => {
      const up = window.scrollY < last;
      last = window.scrollY;
      if (hold.current.held) return;
      const foot = atFoot();
      if (hold.current.jumping) {
        if (foot) hold.current.jumping = false;
        return;
      }
      if (byHand && (foot || up)) hold.current.stick = foot;
      if (foot) setNewBelow(false);
    };
    const events = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    for (const name of events)
      window.addEventListener(name, hand, { passive: true });
    window.addEventListener("scroll", scrolled, { passive: true });
    const grown = new ResizeObserver(keep);
    grown.observe(document.body);
    const stop = router.subscribe("onRendered", () =>
      requestAnimationFrame(keep),
    );
    return () => {
      for (const name of events) window.removeEventListener(name, hand);
      window.removeEventListener("scroll", scrolled);
      grown.disconnect();
      stop();
    };
  }, [router]);

  const jump = () => {
    hold.current.stick = true;
    hold.current.jumping = true;
    setNewBelow(false);
    toBottom(true);
  };

  const keepInPlace = (element: Element | null, change: () => void) => {
    if (!element) return change();
    const now = hold.current;
    const top = element.getBoundingClientRect().top;
    now.held = true;
    flushSync(change);
    window.scrollBy(0, element.getBoundingClientRect().top - top);
    now.stick = atFoot();
    // Past the resize and scroll this change causes, the feed holds again.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        now.held = false;
      }),
    );
  };

  return { newBelow, jump, keepInPlace };
}
