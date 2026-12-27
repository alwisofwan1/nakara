import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import { scrollBack } from "../../app/phone-page";
import { closeBy, paneStep } from "./phone-automations";

/**
 * An automation's details, or New automation, as a page of their own on a
 * phone (#44). Opening pushes a history entry, so the browser's Back and the
 * navigation's Automations close them; the list then stands where it was, and
 * the focus returns to what opened them. On a desktop nothing is pushed.
 */
export function usePane({
  phone,
  pane,
  onClose,
  from,
}: {
  phone: boolean;
  /** What is open; null for nothing. */
  pane: string | null;
  onClose: () => void;
  /** The list behind a pane that is open from the start. */
  from?: { scrollY: number; focus: string } | "" | undefined;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const at = useRouterState({ select: (s) => s.location });
  const entry = at.state.pane === true;
  const now = at.state.__TSR_index;
  // On its way to another page this one is still here, and changes nothing.
  const here = /\/automations\/?$/.test(at.pathname);
  const opening = useRef<{ pushed: boolean; at: number | undefined }>(null);
  const list = useRef(from || { scrollY: 0, focus: "" });

  useEffect(() => {
    if (!here) return;
    const step = paneStep({
      phone,
      paneOpen: pane !== null,
      entry,
      pushed: opening.current?.pushed ?? false,
    });
    if (pane === null) opening.current = null;
    if (step === "push" && !opening.current) {
      opening.current = { pushed: false, at: undefined };
      void navigate({
        to: ".",
        search: (prev) => prev,
        state: { pane: true },
        resetScroll: false,
      });
    } else if (step === "opened") opening.current = { pushed: true, at: now };
    else if (step === "close") onClose();
    else if (step === "clear")
      void navigate({
        to: ".",
        search: (prev) => prev,
        state: (prev) => ({ ...prev, pane: undefined }),
        replace: true,
        resetScroll: false,
      });
  }, [here, phone, pane, entry, now, navigate, onClose]);

  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = pane;
    if (!phone || was === pane) return;
    if (pane !== null) {
      window.scrollTo(0, 0);
      return;
    }
    document.getElementById(list.current.focus)?.focus({ preventScroll: true });
    return scrollBack(router, list.current.scrollY);
  }, [phone, pane, router]);

  return {
    /** Before opening: where the list stands, and what gets the focus back. */
    leave: (focus: string) => {
      list.current = { scrollY: window.scrollY, focus };
    },
    /** The next close focuses this instead, as after a creation. */
    returnTo: (focus: string) => {
      list.current.focus = focus;
    },
    listScrollY: () => list.current.scrollY,
    close: () => {
      if (!entry) onClose();
      else if (closeBy({ openedAt: opening.current?.at, now }) === "back")
        router.history.back();
      else
        void navigate({
          to: ".",
          search: (prev) => prev,
          state: (prev) => ({ ...prev, pane: undefined }),
          replace: true,
          resetScroll: false,
        });
    },
  };
}
