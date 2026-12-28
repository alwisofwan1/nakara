// Older history in a chat-order feed (#234): the timeline loads a page at a
// time, newest first; nearing the top loads the page before, and the post
// being read stays where it is.
import type {
  InfiniteData,
  UseInfiniteQueryResult,
} from "@tanstack/react-query";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  ConversationSummaryDto,
  ThreadItemDto,
  TimelineDto,
} from "../../../src/web/api.ts";

type Pages = UseInfiniteQueryResult<InfiniteData<TimelineDto>>;

/** Pages a deep link loads at most while looking for its post. */
const SEEK_PAGES = 20;

/** Every loaded post once: a refreshed page can overlap the one below it. */
export function loadedPosts(data: InfiniteData<TimelineDto> | undefined): {
  items: ThreadItemDto[];
  conversations: ConversationSummaryDto[];
} {
  const items = new Map<number, ThreadItemDto>();
  const conversations = new Map<number, ConversationSummaryDto>();
  for (const page of data?.pages ?? [])
    for (const post of page.posts)
      if (post.kind === "item") {
        if (!items.has(post.item.id)) items.set(post.item.id, post.item);
      } else if (!conversations.has(post.conversation.id))
        conversations.set(post.conversation.id, post.conversation);
  return {
    items: [...items.values()],
    conversations: [...conversations.values()],
  };
}

/** The first post or row still on screen, and where. */
function firstInView(): { element: Element; top: number } | null {
  for (const element of document.querySelectorAll(
    ".thread-feed .thread-post, .thread-feed .thread-done-row",
  )) {
    const box = element.getBoundingClientRect();
    if (box.bottom > 0) return { element, top: box.top };
  }
  return null;
}

/**
 * The feed's top: while older posts remain, a line that loads them as it
 * nears the screen (within a screen's height) and says so; once none remain,
 * the channel's beginning. `seek`: a selected post is not loaded yet, so older
 * pages load until it is, `SEEK_PAGES` at most.
 */
export function Older({
  pages,
  seek,
  beginning,
}: {
  pages: Pages;
  seek: boolean;
  beginning: ReactNode;
}) {
  const line = useRef<HTMLDivElement>(null);
  const kept = useRef<{ element: Element; top: number } | null>(null);
  const {
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = pages;
  const loaded = pages.data?.pages.length ?? 0;
  // Counts settled loads, so the line is watched again after each one: a
  // refresh can cancel a load before it ever renders as fetching.
  const [settled, setSettled] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: watches again once a load has settled.
  useEffect(() => {
    const at = line.current;
    if (!at || !hasNextPage || isFetchingNextPage || isFetchNextPageError)
      return;
    const near = new IntersectionObserver(
      (entries) => {
        // One call can bring several changes, the newest last; no other call
        // comes until the line leaves and returns (#277).
        if (!entries.at(-1)?.isIntersecting) return;
        near.disconnect();
        kept.current = firstInView();
        void fetchNextPage().finally(() => setSettled((n) => n + 1));
      },
      { rootMargin: "100% 0px 0px 0px" },
    );
    near.observe(at);
    return () => near.disconnect();
  }, [
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    settled,
  ]);

  // The page above is in: put back what was being read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a page is added.
  useLayoutEffect(() => {
    const was = kept.current;
    kept.current = null;
    if (!was?.element.isConnected) return;
    const moved = was.element.getBoundingClientRect().top - was.top;
    if (moved) window.scrollBy(0, moved);
  }, [loaded]);

  useEffect(() => {
    if (seek && hasNextPage && !isFetchingNextPage && loaded < SEEK_PAGES)
      void fetchNextPage();
  }, [seek, hasNextPage, isFetchingNextPage, loaded, fetchNextPage]);

  if (!hasNextPage)
    return pages.data ? (
      <header className="thread-beginning">{beginning}</header>
    ) : null;
  return (
    <div ref={line} className="thread-older" role="status">
      {isFetchNextPageError ? (
        <>
          Couldn't load older posts.
          <button
            type="button"
            className="ghost"
            onClick={() => {
              kept.current = firstInView();
              void fetchNextPage();
            }}
          >
            Try again
          </button>
        </>
      ) : (
        isFetchingNextPage && "Loading older posts…"
      )}
    </div>
  );
}
