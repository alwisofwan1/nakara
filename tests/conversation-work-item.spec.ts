import { expect, type Page, test } from "@playwright/test";

// Making a Work Item from a Conversation (#145). These create Work Items in
// the root server, so the dev project, which shares it, skips them.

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
// Tests run in parallel, so they count only their own Work Items.
const titled = async (page: Page, title: string) =>
  (
    (await (await page.request.get("./api/f/default/items")).json()).items as {
      title: string;
    }[]
  ).filter((i) => i.title === title).length;
const madeFrom = async (page: Page, id: number) =>
  (await (await page.request.get(`./api/conversations/${id}`)).json()).workItems
    .length as number;

for (const width of [1440, 390]) {
  test(`an offered Work Item is drafted, created and opened, at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === "dev", "Shares the root server");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    const id = await conversationId(page, "Imports keep failing overnight");
    await page.goto(`./f/default/threads?conversation=${id}`);
    const panel = page.getByRole("complementary", {
      name: `Conversation #${id}`,
    });
    const answer = panel
      .getByRole("list", { name: "Messages" })
      .getByRole("article")
      .filter({ hasText: "The tide import drops a file" });

    // The offer shows as a button on the answer; it opens the draft.
    await answer.getByRole("button", { name: "Make it a Work Item" }).click();
    const draft = panel.getByRole("form", { name: "Draft Work Item" });
    const title = draft.getByLabel("Title");
    await expect(title).toHaveValue("Retry the tide import on timeouts");
    await expect(draft.getByLabel("Repository")).toHaveValue("acme/widgets");
    await expect(draft.getByLabel("Request")).toHaveValue(
      /Retry it twice, with backoff/,
    );
    await title.fill(
      `Retry the tide import (${testInfo.project.name} ${width})`,
    );
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`work-item-draft-${width}.png`),
      fullPage: true,
    });

    // Create makes it, once, and the Conversation says so.
    const name = `Retry the tide import (${testInfo.project.name} ${width})`;
    await draft.getByRole("button", { name: "Create Work Item" }).click();
    const created = panel.getByRole("listitem").filter({
      hasText: new RegExp(`Created #\\d+ ${name.replace(/[()]/g, "\\$&")}`),
    });
    await expect(created).toHaveCount(1);
    await expect(draft).toHaveCount(0);
    expect(await titled(page, name)).toBe(1);
    const itemId = Number(
      /Created #(\d+)/.exec((await created.textContent()) ?? "")?.[1],
    );

    // The feed's post carries it.
    if (width > 390)
      await expect(page.locator(`#conversation-${id}`)).toContainText(
        `→ #${itemId}`,
      );

    // Open goes to the Work Item, which links back to its Conversation.
    await created.getByRole("link", { name: "Open" }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${itemId}$`));
    const back = page
      .getByRole("link", { name: "Imports keep failing overnight" })
      .first();
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(
      new RegExp(`/f/default/threads\\?conversation=${id}$`),
    );
    expect(errors).toEqual([]);
  });
}

test("any Foreman answer can be drafted from its menu, and Discard leaves nothing", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
  const id = await conversationId(page, "What is blocked right now?");
  await page.goto(`./f/default/threads?conversation=${id}`);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const answer = panel
    .getByRole("list", { name: "Messages" })
    .getByRole("article")
    .filter({ hasText: "Nothing is blocked." });
  await expect(
    answer.getByRole("button", { name: "Make it a Work Item" }),
  ).toHaveCount(0);
  await answer.getByRole("button", { name: "More for this answer" }).click();
  await page.getByRole("menuitem", { name: "Make it a Work Item" }).click();
  const draft = panel.getByRole("form", { name: "Draft Work Item" });
  await expect(draft.getByLabel("Title")).toHaveValue(
    "What is blocked right now?",
  );
  await expect(draft.getByLabel("Request")).toHaveValue(
    /^Nothing is blocked\./,
  );
  const before = await madeFrom(page, id);
  const messages = (
    await (await page.request.get(`./api/conversations/${id}`)).json()
  ).messages.length;
  await draft.getByRole("button", { name: "Discard" }).click();
  await expect(draft).toHaveCount(0);
  expect(await madeFrom(page, id)).toBe(before);
  expect(
    (await (await page.request.get(`./api/conversations/${id}`)).json())
      .messages.length,
  ).toBe(messages);
});
