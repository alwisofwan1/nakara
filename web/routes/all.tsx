import { createFileRoute, Navigate } from "@tanstack/react-router";
import { usePhone } from "../app/phone";
import { Home } from "../features/home/home";
import { conversationSearch } from "../features/home/search";
import { timelineQuery } from "../lib/api";

/** # all on a phone: the feed that a desktop shows as Home. */
export const Route = createFileRoute("/all")({
  staticData: { title: "# all" },
  validateSearch: conversationSearch,
  loader: ({ context }) => {
    void context.queryClient.prefetchInfiniteQuery(timelineQuery(null));
  },
  component: All,
});

function All() {
  const search = Route.useSearch();
  if (!usePhone()) return <Navigate to="/home" search={search} replace />;
  return <Home selected={search.conversation} />;
}
