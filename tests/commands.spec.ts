import { expect, test } from "@playwright/test";

// Bot commands (#181): /inbox and /status answered from the factory's data as
// Nakara, with no model run. They post Conversations in the root server, so
// the dev project, which shares it, skips them.

for (const width of [1440, 390]) {
  test(`/inbox in the composer answers from data, its rows open their Work Item, at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === "dev", "Shares the root server");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("./f/default/threads");
    const composer = page.getByLabel(/^(Ask the Foreman|New work) .*#default$/);
    await composer.fill("/inbox");
    await composer.press("Enter");

    const panel = page.getByRole("complementary", {
      name: /Conversation #\d+/,
    });
    const answer = panel.getByRole("region", { name: "Nakara's answer" });
    await expect(answer).toBeVisible({ timeout: 15_000 });
    // The seeded factory has work waiting.
    await expect(answer).toContainText(/Needs you \(\d+\)/);
    await expect(panel.getByText("Foreman is thinking")).toHaveCount(0);
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`inbox-${width}.png`),
      fullPage: true,
    });

    const first = answer.getByRole("link", { name: /^#\d+ / }).first();
    const itemId = /#(\d+)/.exec((await first.textContent()) ?? "")?.[1];
    await first.click();
    await expect(page).toHaveURL(new RegExp(`/items/${itemId}$`));
    expect(errors).toEqual([]);
  });
}

test("typing / at the start of a composer lists the commands; arrows and Enter pick one, and it runs", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./f/default/threads");
  const composer = page.getByLabel(/^(Ask the Foreman|New work) .*#default$/);
  await composer.fill("/");
  const list = page.getByRole("listbox", { name: "Commands" });
  await expect(list).toBeVisible();
  for (const name of ["/inbox", "/prs", "/status", "/approve", "/changes"])
    await expect(
      list.getByRole("option", { name: new RegExp(`^${name}\\b`) }),
    ).toBeVisible();
  // Typing narrows it; Enter picks the active one.
  await composer.pressSequentially("in");
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(composer).toHaveAttribute("aria-expanded", "true");
  await composer.press("Enter");
  await expect(composer).toHaveValue("/inbox ");
  await expect(list).toHaveCount(0);
  // Only at the start: a / later in the text is text.
  await composer.fill("see a/b");
  await expect(list).toHaveCount(0);
  // Escape closes it.
  await composer.fill("");
  await composer.pressSequentially("/sta");
  await expect(list.getByRole("option")).toHaveCount(1);
  await composer.press("Escape");
  await expect(list).toHaveCount(0);
  // A command typed whole sends on Enter.
  await composer.fill("/inbox");
  await composer.press("Enter");
  await expect(
    page
      .getByRole("complementary", { name: /Conversation #\d+/ })
      .getByRole("region", { name: "Nakara's answer" }),
  ).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
});
