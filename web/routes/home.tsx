import { createFileRoute, Navigate } from "@tanstack/react-router";
import { usePhone } from "../app/phone";
import { Home } from "../features/home/home";
import { PhoneHome } from "../features/home/phone-home";
import { conversationSearch } from "../features/home/search";
import { timelineQuery } from "../lib/api";

export const Route = createFileRoute("/home")({
  staticData: { title: "Home" },
  validateSearch: conversationSearch,
  loader: ({ context }) => {
    void context.queryClient.prefetchInfiniteQuery(timelineQuery(null));
  },
  component: HomePage,
});

function HomePage() {
  const search = Route.useSearch();
  if (!usePhone()) return <Home selected={search.conversation} />;
  // On a phone the feed is a channel of its own, # all.
  if (search.conversation)
    return <Navigate to="/all" search={search} replace />;
  return <PhoneHome />;
}
