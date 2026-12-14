import { createFileRoute } from "@tanstack/react-router";
import { Home } from "../features/home/home";
import { homeConversationsQuery } from "../lib/api";

/** The Conversation open in the panel beside Home's feed. */
type Search = { conversation?: number };

export const Route = createFileRoute("/home")({
  staticData: { title: "Home" },
  validateSearch: (raw: Record<string, unknown>): Search => {
    const id = Number(raw.conversation);
    return Number.isInteger(id) && id > 0 ? { conversation: id } : {};
  },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(homeConversationsQuery());
  },
  component: HomePage,
});

function HomePage() {
  const { conversation } = Route.useSearch();
  return <Home selected={conversation} />;
}
