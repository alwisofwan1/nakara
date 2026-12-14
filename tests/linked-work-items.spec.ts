import { expect, type Page, test } from "@playwright/test";

// Linked Work Items across factories (#148). These create Work Items in the
// root server, so the dev project, which shares it, skips them.

const conversationId = async (page: Page, title: string) => {
  const { conversations } = await (
    await page.request.get("./api/f/default/conversations")
  ).json();
  const found = (conversations as { id: number; title: string }[]).find(
    (c) => c.title === title,
  );
  if (!found) throw new Error(`No Conversation "${title}"`);
  return found.id;
};

for (const width of [1440, 390]) {
  test(`Create both makes linked Work Items in two factories, and each page shows the other, at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === "dev", "Shares the root server");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    const id = await conversationId(page, "Balances in harbor");
    await page.goto(`./f/default/threads?conversation=${id}`);
    const panel = page.getByRole("complementary", {
      name: `Conversation #${id}`,
    });

    // The offer lists both, in order.
    await panel
      .getByRole("button", { name: "Make them Work Items (2, linked)" })
      .click();
    const draft = panel.getByRole("form", { name: "Draft Linked Work Items" });
    await expect(draft).toContainText("Goes first");
    const then = draft.getByRole("list", {
      name: "Then, each waiting for the one before",
    });
    await expect(then).toContainText("Show balances in harbor");
    await expect(then).toContainText("#harbor");
    const first = `Expose the balances API (${width})`;
    await draft.getByLabel("Title").fill(first);
    await expect(then).toContainText(`waits for ${first}`);
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`linked-draft-${width}.png`),
      fullPage: true,
    });
    await draft.getByRole("button", { name: "Create both" }).click();

    const created = panel
      .getByRole("listitem")
      .filter({ hasText: `Created #` })
      .filter({ hasText: first });
    await expect(created).toHaveCount(1);
    const [, apiId, uiId] =
      /Created #(\d+) .*#(\d+) Show balances in harbor, which waits for it/.exec(
        (await created.textContent()) ?? "",
      ) ?? [];

    // The waiting one says what it waits for, and links to it.
    await page.goto(`./items/${uiId}`);
    const note = page.getByRole("note");
    await expect(note).toContainText(
      `Waiting on default #${apiId}. I start when its PR merges.`,
    );
    // Its status names what it waits on, not the Operator.
    await expect(
      page.getByRole("complementary", { name: "Properties" }),
    ).toContainText(`Waiting on default #${apiId}`);
    await page.screenshot({
      path: testInfo.outputPath(`linked-waiting-${width}.png`),
      fullPage: true,
    });
    await note.getByRole("link", { name: `default #${apiId}` }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${apiId}$`));
    // And the first shows what waits for it.
    await expect(
      page.getByRole("link", { name: `harbor #${uiId}` }).first(),
    ).toBeVisible();
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    expect(errors).toEqual([]);
  });
}
