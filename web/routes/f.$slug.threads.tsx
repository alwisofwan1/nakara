import { createFileRoute } from "@tanstack/react-router";
import { Threads } from "../features/threads/threads";
import { activityQuery, conversationsQuery } from "../lib/api";

/** The selected work item or Conversation, open in the panel beside the feed. */
type Search = { item?: number; conversation?: number };

const positive = (raw: unknown) => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : undefined;
};

export const Route = createFileRoute("/f/$slug/threads")({
  staticData: { title: "Threads" },
  // One panel at a time: a work item wins over a Conversation.
  validateSearch: (raw: Record<string, unknown>): Search => {
    const item = positive(raw.item);
    if (item) return { item };
    const conversation = positive(raw.conversation);
    return conversation ? { conversation } : {};
  },
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(activityQuery(params.slug));
    void context.queryClient.prefetchQuery(conversationsQuery(params.slug));
  },
  component: ThreadsPage,
});

function ThreadsPage() {
  const { slug } = Route.useParams();
  const { item, conversation } = Route.useSearch();
  // Keyed by the factory: its filter and composer start over in another one.
  return (
    <Threads
      key={slug}
      slug={slug}
      selected={item}
      selectedConversation={conversation}
    />
  );
}
