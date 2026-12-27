import { expect, type Page, test } from "@playwright/test";
import { pick } from "./phone.ts";
import { archivedTalk } from "./talks.ts";

// Home and @factory mentions (#147).

const homeComposer = (page: Page) =>
  page.getByRole("combobox", { name: "Ask in Home" });

for (const width of [1440, 390]) {
  test(`Home lists the digest and asks the Foremen a message mentions, in turn, at ${width}px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("./");
    if (width > 390)
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Home" })
        .click();
    else await page.goto("./all");
    await expect(page).toHaveURL(width > 390 ? /\/home$/ : /\/all$/);
    // On a phone it is the channel # all.
    await expect(
      width > 390
        ? page.getByRole("heading", { name: "Home", exact: true })
        : page.getByRole("button", { name: /# all/ }),
    ).toBeVisible();

    // The daily digest is a post of its own, with a row per factory.
    const digest = page
      .getByRole("region", { name: "Report of every factory" })
      .first();
    await expect(digest).toBeVisible();
    await expect(digest.getByRole("table")).toContainText("#harbor");

    // @ offers the factories' Foremen; the keyboard picks one.
    const composer = homeComposer(page);
    await expect(composer).toHaveAttribute(
      "placeholder",
      // Shorter on a phone: it stays on the one line (#43).
      width > 390 ? /^Ask @default, @harbor/ : /^Ask @default/,
    );
    await composer.click();
    await composer.pressSequentially("@har");
    const list = page.getByRole("listbox", { name: "Foremen" });
    await expect(list.getByRole("option", { name: /@harbor/ })).toContainText(
      "Foreman of Harbor",
    );
    await composer.press("Enter");
    await expect(composer).toHaveValue("@harbor ");
    await composer.pressSequentially("@def");
    await composer.press("Tab");
    await composer.pressSequentially(`what is blocked? (${width})`);
    await expect(composer).toHaveValue(
      `@harbor @default what is blocked? (${width})`,
    );
    await page.screenshot({
      path: testInfo.outputPath(`home-${width}.png`),
      fullPage: true,
    });
    await composer.press("Enter");

    // Two answers, in mention order, each its own factory's Foreman.
    const panel = page.getByRole("complementary", {
      name: /Conversation #\d+/,
    });
    const answers = panel.getByRole("article").filter({ hasText: "Foreman" });
    await expect(answers).toHaveCount(2, { timeout: 30_000 });
    await expect(answers.nth(0)).toContainText("#harbor");
    await expect(answers.nth(0)).toContainText("Harbor here");
    await expect(answers.nth(1)).toContainText("#default");
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`home-answers-${width}.png`),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
}

test("a Home message naming no Foreman asks who should answer", async ({
  page,
}) => {
  await page.goto("./home");
  const composer = homeComposer(page);
  await composer.fill("Write a haiku about tides");
  await composer.press("Enter");
  const panel = page.getByRole("complementary", { name: /Conversation #\d+/ });
  await expect(panel).toContainText(
    "Who should answer? Mention a factory's Foreman",
    {
      timeout: 15_000,
    },
  );
  await expect(panel.getByText("Foreman is thinking")).toHaveCount(0);
});

// One after the other: both archive at Home, and the second counts it all.
test.describe("Home's archive", () => {
  test.describe.configure({ mode: "default" });

  test("a Home thread's menu on a phone renames, archives and deletes (#43)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const id = await archivedTalk(page, null, "Home notes", false);
    const url = `./api/conversations/${id}`;
    try {
      const stored = async () =>
        (await (await page.request.get(url)).json()).conversation as {
          title: string;
          archivedAt: string | null;
        };
      await page.goto(`./home?conversation=${id}`);
      await expect(page).toHaveURL(new RegExp(`/all\\?conversation=${id}$`));
      const title = page.locator(".phone-thread-title");
      const field = page.getByRole("textbox", { name: "Conversation title" });
      await expect(title).toHaveText("Home notes");

      await pick(page, "Thread menu", "Rename");
      await field.fill("Never saved");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(title).toHaveText("Home notes");
      expect((await stored()).title).toBe("Home notes");
      await pick(page, "Thread menu", "Rename");
      await field.fill("Home notes, saved");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(title).toHaveText("Home notes, saved");
      expect((await stored()).title).toBe("Home notes, saved");
      await page.reload();
      await expect(title).toHaveText("Home notes, saved");

      // Delete is offered only once it is archived.
      await page.getByRole("button", { name: "Thread menu" }).click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Rename",
        "Archive",
        "Search",
        "New work",
      ]);
      await page.getByRole("menuitem", { name: "Archive" }).click();
      const archived = async () => (await stored()).archivedAt !== null;
      await expect.poll(archived).toBe(true);
      await expect(
        page.locator(".phone-thread-header .phone-header-facts"),
      ).toContainText("Archived");
      await page.reload();
      await pick(page, "Thread menu", "Unarchive");
      await expect.poll(archived).toBe(false);
      await pick(page, "Thread menu", "Archive");
      await expect.poll(archived).toBe(true);

      await pick(page, "Thread menu", "Delete permanently");
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /^Delete/ }).click();
      await expect(page).toHaveURL(/\/all$/);
      await expect(homeComposer(page)).toBeVisible();
      await expect(page.locator(".thread-panel")).toHaveCount(0);
      expect((await page.request.get(url)).status()).toBe(404);
    } finally {
      // Left archived by a failure, it would be counted below.
      await page.request.post(`${url}/unarchive`);
    }
  });

  test("Delete all archived in Home takes Home's archive only (#237)", async ({
    page,
  }) => {
    const ids = [
      await archivedTalk(page, null, "Home one"),
      await archivedTalk(page, null, "Home two"),
    ];
    const active = await archivedTalk(page, null, "Home active", false);
    const lighthouse = await archivedTalk(page, "lighthouse", "Kept");
    await page.goto("./home");
    const filter = page.getByRole("radiogroup", { name: "Show" });
    const open = page.getByRole("button", { name: "Delete all archived" });
    await expect(filter).toBeVisible();
    await expect(open).toHaveCount(0);
    await filter.getByRole("radio", { name: "Archived, 2" }).click();
    await open.click();
    const dialog = page.getByRole("dialog", {
      name: "Delete all archived Conversations of Home?",
    });
    await expect(dialog).toContainText(
      "2 archived Conversations of Home will be deleted with their 4 messages",
    );
    await dialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect(page.locator(".toast")).toContainText(
      "2 Conversations deleted",
    );
    await expect(page.getByText("Nothing archived")).toBeVisible();
    await expect(open).toHaveCount(0);
    await filter.getByRole("radio", { name: /^Conversations/ }).click();
    await expect(page.locator(`#conversation-${active}`)).toBeVisible();
    const status = async (id: number) =>
      (await page.request.get(`./api/conversations/${id}`)).status();
    for (const id of ids) expect(await status(id)).toBe(404);
    for (const id of [active, lighthouse]) expect(await status(id)).toBe(200);
  });
});
