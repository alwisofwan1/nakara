import { expect, type Page, test } from "@playwright/test";

// Home and @factory mentions (#147). Asking posts in the root server, so
// the dev project, which shares it, skips those.

const homeComposer = (page: Page) =>
  page.getByRole("combobox", { name: "Ask in Home" });

for (const width of [1440, 390]) {
  test(`Home lists the digest and asks the Foremen a message mentions, in turn, at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === "dev", "Shares the root server");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("./");
    if (width > 390)
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Home" })
        .click();
    else await page.goto("./home");
    await expect(page).toHaveURL(/\/home$/);
    await expect(
      page.getByRole("heading", { name: "Home", exact: true }),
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
      /^Ask @default, @harbor/,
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
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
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
