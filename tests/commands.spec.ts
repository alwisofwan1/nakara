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
