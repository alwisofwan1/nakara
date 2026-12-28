import { type RefObject, useEffect, useRef } from "react";

/** How far a card moves before letting go passes it. */
export const PASS = 96;
const LEAVE_MS = 220;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Move a card out: to the left where it was passed, up where it was decided. */
export async function leave(
  card: HTMLElement | null,
  way: "left" | "up",
): Promise<void> {
  if (!card || still()) return;
  const to =
    way === "left" ? "translateX(-115%) rotate(-5deg)" : "translateY(-60%)";
  await card
    .animate([{ transform: to, opacity: 0 }], {
      duration: LEAVE_MS,
      easing: "cubic-bezier(0.5, 0, 0.75, 0)",
      fill: "forwards",
    })
    .finished.catch(() => {});
}

/**
 * A swipe to the left passes the card and never decides
 * (docs/specs/phone-redesign-3.md, 26). To the right nothing moves: there iOS
 * has its own way back. Up and down scroll the card.
 */
export function useSwipe(
  card: RefObject<HTMLElement | null>,
  onPass: () => void,
): void {
  const pass = useRef(onPass);
  pass.current = onPass;
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    let from: { x: number; y: number; id: number } | undefined;
    let dx = 0;
    const settle = () => {
      from = undefined;
      dx = 0;
      element.style.transform = "";
    };
    const down = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0)
        from = { x: event.clientX, y: event.clientY, id: event.pointerId };
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== from?.id) return;
      const x = event.clientX - from.x;
      if (dx === 0) {
        // Not yet a swipe, or one that goes another way.
        if (x > -10 || Math.abs(event.clientY - from.y) > -x) return;
        element.setPointerCapture(event.pointerId);
      }
      dx = Math.min(x, -1);
      element.style.transform = `translateX(${dx}px) rotate(${dx / 60}deg)`;
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== from?.id) return;
      const passed = dx < -PASS;
      if (passed) {
        from = undefined;
        dx = 0;
        pass.current();
      } else settle();
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", settle);
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", settle);
    };
  }, [card]);
}
