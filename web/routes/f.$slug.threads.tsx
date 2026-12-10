import { createFileRoute } from "@tanstack/react-router";
import { Threads } from "../features/threads/threads";
import { activityQuery } from "../lib/api";

/** The selected work item, open in the panel beside the feed. */
type Search = { item?: number };

export const Route = createFileRoute("/f/$slug/threads")({
  staticData: { title: "Threads" },
  validateSearch: (raw: Record<string, unknown>): Search => {
    const item = Number(raw.item);
    return Number.isInteger(item) && item > 0 ? { item } : {};
  },
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(activityQuery(params.slug));
  },
  component: ThreadsPage,
});

function ThreadsPage() {
  const { slug } = Route.useParams();
  const { item } = Route.useSearch();
  return <Threads slug={slug} selected={item} />;
}
