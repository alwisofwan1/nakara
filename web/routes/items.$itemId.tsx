import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { itemQuery, loadPage } from "../lib/api";
import { ItemView } from "../features/item/item-view";
import { ItemThread } from "../features/threads/item-thread";
import { usePhone } from "../app/phone";
import { defaultFactory } from "../app/runtime";
import { usePageCrumbs } from "../app/shell";

export const Route = createFileRoute("/items/$itemId")({
  loader: ({ context, params }) => {
    const id = Number(params.itemId);
    if (!Number.isInteger(id) || id <= 0) throw notFound();
    return loadPage(context.queryClient, itemQuery(id));
  },
  component: ItemPage,
});

function ItemPage() {
  const id = Number(Route.useParams().itemId);
  const { data: item } = useSuspenseQuery(itemQuery(id));
  usePageCrumbs(
    [
      {
        label: "Activity",
        href: `/f/${item.factory || defaultFactory.slug}/activity`,
      },
      { label: `#${id}` },
    ],
    item.factory,
  );
  // A phone reads it as the same thread as in its channel.
  if (usePhone()) return <ItemThread key={item.id} id={item.id} />;
  return <ItemView key={item.id} item={item} />;
}
