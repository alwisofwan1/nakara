import { createFileRoute, redirect } from "@tanstack/react-router";
import { usePageCrumbs } from "../app/shell";
import { GONE } from "../features/threads/delete-text";
import { conversationQuery, loadPage } from "../lib/api";

/**
 * `c#12` links here (#184): the Conversation opens beside its own feed, its
 * factory's Threads or Home, whichever it belongs to.
 */
export const Route = createFileRoute("/c/$conversationId")({
  loader: async ({ context, params }) => {
    const id = Number(params.conversationId);
    const { conversation } = await loadPage(
      context.queryClient,
      conversationQuery(id),
    );
    throw conversation.factory === null
      ? redirect({ to: "/home", search: { conversation: id }, replace: true })
      : redirect({
          to: "/f/$slug/threads",
          params: { slug: conversation.factory },
          search: { conversation: id },
          replace: true,
        });
  },
  notFoundComponent: Gone,
});

/** A link to a Conversation that was deleted (#237), or never was. */
function Gone() {
  usePageCrumbs([{ label: "Conversation" }]);
  return <p>{GONE}</p>;
}
