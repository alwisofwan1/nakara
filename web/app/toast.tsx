import * as Toast from "@radix-ui/react-toast";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

export interface Notice {
  title: string;
  description?: string;
  /** `held`: not done yet, so it says neither. */
  tone: "ok" | "bad" | "held";
  /** A button in the notice, such as Reload after a conflict. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds, where the usual time does not fit. */
  lasts?: number;
}

/** Shows a notice; its id takes it away again (`useDismissToast`). */
const ToastContext = createContext<(notice: Notice) => number>(() => 0);
export const useToast = () => useContext(ToastContext);
const DismissContext = createContext<(id: number) => void>(() => {});
export const useDismissToast = () => useContext(DismissContext);

/**
 * While toasts show, the page may scroll on by the toast stack's height
 * (`--toast-space` on the root), so its last row can sit above them. The
 * empty viewport keeps its padding, so the space counts only while it holds a
 * toast; a toast that closes or is swiped away shrinks it, which measures again.
 */
function useToastSpace() {
  const viewport = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      // Where the stack scrolls (a phone, #43), its newest toast stays in view.
      element.scrollTop = element.scrollHeight;
      const space = element.childElementCount ? element.offsetHeight : 0;
      if (space) root.style.setProperty("--toast-space", `${space}px`);
      else root.style.removeProperty("--toast-space");
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--toast-space");
    };
  }, []);
  return viewport;
}

export function Toaster({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<(Notice & { id: number })[]>([]);
  const viewport = useToastSpace();
  // The newest toast stays in view, and a phone's dock leaves it its room
  // (`--toast-newest`: its height and the stack's padding).
  // biome-ignore lint/correctness/useExhaustiveDependencies: again for each new toast.
  useEffect(() => {
    const stack = viewport.current;
    const newest = stack?.lastElementChild as HTMLElement | null | undefined;
    if (!stack || !newest) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      const { paddingTop, paddingBottom } = getComputedStyle(stack);
      const room =
        newest.offsetHeight +
        Number.parseFloat(paddingTop) +
        Number.parseFloat(paddingBottom);
      root.style.setProperty("--toast-newest", `${room}px`);
      stack.scrollTop = stack.scrollHeight;
    });
    observer.observe(newest);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--toast-newest");
    };
  }, [notices, viewport]);
  const show = (notice: Notice) => {
    const id = Date.now() + Math.random();
    setNotices((list) => [...list, { ...notice, id }]);
    return id;
  };
  const dismiss = (id: number) =>
    setNotices((list) => list.filter((n) => n.id !== id));
  return (
    <Toast.Provider swipeDirection="right">
      <ToastContext.Provider value={show}>
        <DismissContext.Provider value={dismiss}>
          {children}
        </DismissContext.Provider>
      </ToastContext.Provider>
      {notices.map((notice) => (
        <Toast.Root
          key={notice.id}
          className={`toast ${notice.tone}`}
          type={notice.tone === "bad" ? "foreground" : "background"}
          {...(notice.lasts && { duration: notice.lasts })}
          onOpenChange={(open) => {
            if (!open) dismiss(notice.id);
          }}
        >
          <Toast.Title className="font-semibold">{notice.title}</Toast.Title>
          {notice.description && (
            <Toast.Description className="text-muted">
              {notice.description}
            </Toast.Description>
          )}
          {notice.action && (
            <Toast.Action
              altText={notice.action.label}
              className="ghost justify-self-start"
              onClick={notice.action.onClick}
            >
              {notice.action.label}
            </Toast.Action>
          )}
          <Toast.Close className="toast-close" aria-label="Dismiss">
            ×
          </Toast.Close>
        </Toast.Root>
      ))}
      <Toast.Viewport ref={viewport} className="toast-viewport" />
    </Toast.Provider>
  );
}
