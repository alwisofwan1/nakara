import { useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";

/** Scroll the page to its foot, where a chat-order feed's newest post sits. */
export const toBottom = () =>
  window.scrollTo({ top: document.documentElement.scrollHeight });

/** Whether the page sits at its foot, give or take a few pixels. */
const atFoot = () =>
  document.documentElement.scrollHeight - window.innerHeight - window.scrollY <=
  8;

/**
 * Keep a chat-order feed (#230) at its newest post. The page opens at its
 * foot, before paint once `ready`, and again whenever `view` changes (a
 * filter); while it is there, the feed growing (posts and fonts loading, a
 * new post) keeps it there. Scrolling up by hand lets go; coming back to the
 * foot holds again. Not while `selected`: a selected post is brought into
 * view instead. The router puts a newly rendered page at the top, a
 * redirect twice, so the foot is set again once it has.
 */
export function useStickToBottom(
  ready: boolean,
  view: unknown,
  selected: boolean,
) {
  const router = useRouter();
  const hold = useRef({ stick: true, ready, selected });
  hold.current.ready = ready;
  hold.current.selected = selected;
  const seen = useRef<{ view: unknown } | null>(null);
  useLayoutEffect(() => {
    if (!ready || seen.current?.view === view) return;
    seen.current = { view };
    hold.current.stick = !selected;
    if (!selected) toBottom();
  });
  useEffect(() => {
    const keep = () => {
      const now = hold.current;
      if (now.ready && now.stick && !now.selected) toBottom();
    };
    // Only a scroll the Operator made lets go; the page's own do not.
    let byHand = false;
    const hand = () => {
      byHand = true;
    };
    const scrolled = () => {
      if (byHand) hold.current.stick = atFoot();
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
}
