import type { ItemDetailDto } from "../../../src/web/api.ts";

/** What changes as a thread grows, so a new one shows as new activity. */
export const threadKeys = (item: ItemDetailDto) => [
  ...item.conversation.map((entry) => `${entry.kind}:${entry.id}`),
  ...(item.card.kind === "live" ? [`live:${item.card.run.id}`] : []),
  `card:${item.card.kind}`,
];
