import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** How close to the foot still counts as reading the newest message. */
export const NEAR_FOOT = 80;

/** Whether a scroller sits at its foot, give or take `NEAR_FOOT` pixels. */
export const atFootOf = (el: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}) => el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_FOOT;

const reduced = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface ElementAnchor {
  /** Something new landed below while the Operator read above. */
  newBelow: boolean;
  /** Take the view to the newest message and hold it there again. */
  jump: (smooth?: boolean) => void;
  /** Bring an element to the view's top, letting go of the foot if it is above. */
  show: (element: Element) => void;
}

/**
 * Keep a scrolling thread at its newest message, as Slack does: it opens at
 * its foot before paint (again whenever `view` changes, such as another
 * Work Item), and while it is there the content growing (a new message, a
 * run's live card, images loading) keeps it there. Scrolling up by hand lets
 * go, and a key not seen before then sets `newBelow`; scrolling back to the
 * foot holds again. While not `active` it leaves the element alone: a desktop
 * Conversation (#43).
 */
export function useStickInElement(
  ref: RefObject<HTMLElement | null>,
  view: unknown,
  keys: readonly string[],
  active = true,
): ElementAnchor {
  const stick = useRef(true);
  const smoothing = useRef(false);
  // Where the last scroll left the thread, its own included.
  const last = useRef(0);
  const [newBelow, setNewBelow] = useState(false);

  const toFoot = useCallback(
    (smooth = false) => {
      const el = ref.current;
      if (!el) return;
      const behavior = smooth && !reduced() ? "smooth" : "auto";
      if (typeof el.scrollTo === "function")
        el.scrollTo({ top: el.scrollHeight, behavior });
      else el.scrollTop = el.scrollHeight;
      last.current = el.scrollTop;
    },
    [ref],
  );

  // A new thread opens at its foot, before the browser paints it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per view.
  useLayoutEffect(() => {
    if (!active) return;
    stick.current = true;
    setNewBelow(false);
    toFoot();
  }, [view, active]);

  // A message not seen before, while the Operator reads above.
  const known = useRef<ReadonlySet<string> | null>(null);
  const signature = keys.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: keys change with their signature.
  useEffect(() => {
    const was = known.current;
    known.current = new Set(keys);
    if (was && !stick.current && keys.some((key) => !was.has(key)))
      setNewBelow(true);
  }, [signature]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a new view only.
  useEffect(() => {
    known.current = null;
  }, [view]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    // Only the Operator scrolling up lets go. The thread's own scrolls go
    // down, and one can be told only after the thread has grown past it.
    let byHand = false;
    const hand = () => {
      byHand = true;
      smoothing.current = false;
    };
    const scrolled = () => {
      const up = el.scrollTop < last.current;
      last.current = el.scrollTop;
      const foot = atFootOf(el);
      if (smoothing.current) {
        if (foot) smoothing.current = false;
        return;
      }
      if (byHand && (foot || up)) stick.current = foot;
      if (foot) setNewBelow(false);
    };
    const keep = () => {
      if (stick.current) toFoot(smoothing.current);
    };
    const events = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    for (const name of events)
      el.addEventListener(name, hand, { passive: true });
    el.addEventListener("scroll", scrolled, { passive: true });
    const grown = new ResizeObserver(keep);
    grown.observe(el);
    for (const child of Array.from(el.children)) grown.observe(child);
    // Children come and go with the thread; watch the new ones too.
    const added = new MutationObserver(() => {
      for (const child of Array.from(el.children)) grown.observe(child);
      keep();
    });
    added.observe(el, { childList: true });
    return () => {
      for (const name of events) el.removeEventListener(name, hand);
      el.removeEventListener("scroll", scrolled);
      grown.disconnect();
      added.disconnect();
    };
  }, [ref, toFoot, active]);

  const jump = (smooth = true) => {
    stick.current = true;
    smoothing.current = smooth;
    setNewBelow(false);
    toFoot(smooth);
  };

  const show = (element: Element) => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop +=
      element.getBoundingClientRect().top - el.getBoundingClientRect().top;
    last.current = el.scrollTop;
    stick.current = atFootOf(el);
  };

  return { newBelow, jump, show };
}
