import { createFileRoute, Navigate } from "@tanstack/react-router";
import { factorySearch } from "../app/factory";
import { usePhone } from "../app/phone";
import { CatchUp } from "../features/needs-you/catch-up";
import { inboxQuery } from "../lib/api";

/** A phone's round through what waits; a desktop has the Inbox for it. */
export const Route = createFileRoute("/catch-up")({
  staticData: { title: "Catch up" },
  validateSearch: (raw: Record<string, unknown>): { factory?: string } => ({
    factory: factorySearch(raw.factory),
  }),
  loaderDeps: ({ search }) => ({ factory: search.factory }),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(inboxQuery(deps.factory));
  },
  component: Page,
});

function Page() {
  const { factory } = Route.useSearch();
  if (!usePhone()) return <Navigate to="/inbox" search={{ factory }} replace />;
  return <CatchUp factory={factory} />;
}
