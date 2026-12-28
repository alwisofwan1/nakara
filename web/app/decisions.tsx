import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { ApiError } from "../lib/api";
import { DecisionQueue } from "./decision-queue";
import { useDismissToast, useToast } from "./toast";

const DecisionsContext = createContext<DecisionQueue | null>(null);

/**
 * The decisions of a phone that can be undone, over every page: the one that
 * is held outlives the page it was made on.
 */
export function Decisions({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const toast = useToast();
  const dismiss = useDismissToast();
  const [queue] = useState(() => {
    let notice: number | undefined;
    const reload = () =>
      Promise.all(
        [["items"], ["inbox"], ["status"]].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    const made: DecisionQueue = new DecisionQueue({
      held: ({ key, doing, about }) => {
        notice = toast({
          title: doing,
          description: about,
          tone: "held",
          lasts: Number.POSITIVE_INFINITY,
          action: { label: "Undo", onClick: () => made.undo(key) },
        });
      },
      released: () => {
        if (notice !== undefined) dismiss(notice);
        notice = undefined;
      },
      confirmed: ({ done, about }) => {
        toast({ title: done, description: about, tone: "ok" });
        return reload();
      },
      refused: ({ about }, error) => {
        toast({
          title:
            error instanceof ApiError
              ? error.message
              : "Unable to send your decision. It still waits for you.",
          description: about,
          tone: "bad",
        });
        return reload();
      },
    });
    return made;
  });
  // Hidden or closed, the page may never run again: what is held goes now.
  useEffect(() => {
    const leave = () => queue.flush(true);
    const hide = () => document.visibilityState === "hidden" && leave();
    addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    return () => {
      removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [queue]);
  return (
    <DecisionsContext.Provider value={queue}>
      {children}
    </DecisionsContext.Provider>
  );
}

/** Decide something that can be undone, and what is decided but not settled. */
export function useDecisions() {
  const queue = useContext(DecisionsContext);
  if (!queue) throw new Error("useDecisions needs <Decisions>");
  const pending = useSyncExternalStore(queue.subscribe, () => queue.pending);
  return { pending, decide: queue.decide };
}
