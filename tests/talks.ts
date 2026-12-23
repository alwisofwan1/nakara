import type { Page } from "@playwright/test";

/**
 * A Conversation of a factory (null: Home) with two messages and no turn: it
 * starts with a command, which Nakara answers from data. Archived unless
 * `archive` is false. Returns its id.
 */
export async function archivedTalk(
  page: Page,
  slug: string | null,
  title: string,
  archive = true,
): Promise<number> {
  const started = await page.request.post(
    slug === null ? "./api/conversations" : `./api/f/${slug}/conversations`,
    { data: { message: "/inbox" } },
  );
  const { id } = (await started.json()).conversation as { id: number };
  await page.request.patch(`./api/conversations/${id}`, { data: { title } });
  if (archive) await page.request.post(`./api/conversations/${id}/archive`);
  return id;
}
