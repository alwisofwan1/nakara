import { expect, test } from "@playwright/test";

// /report (#146): a report card read from the factory's data, with no model
// run. It posts Conversations in the root server, so the dev project, which
// shares it, skips it.

for (const width of [1440, 390]) {
  test(`/report in the composer posts a report card, at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name === "dev", "Shares the root server");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    await page.goto("./f/default/threads");
    // In either mode: /report is no Work Item. By label: Ask mode's field is
    // a combobox, for its @mentions (#147).
    const composer = page.getByLabel(/^(Ask the Foreman|New work) .*#default$/);
    await composer.fill("/report");
    await composer.press("Enter");

    // The card stands as its own post in the feed.
    const panel = page.getByRole("complementary", {
      name: /Conversation #\d+/,
    });
    const card = panel.getByRole("region", { name: "Report of #default" });
    // Start, open and load run back to back: slow under parallel load.
    await expect(card).toBeVisible({ timeout: 15_000 });
    const stats = card.getByRole("list", { name: "Today" });
    for (const label of [
      "Merged today",
      "Waiting on you",
      "Live runs",
      "Spent today",
    ])
      await expect(stats).toContainText(label);
    await expect(card).toContainText("no model run · $0");
    // The seeded factory has more waiting than a card lists: the rest are in the Inbox.
    await expect(
      card.getByRole("list", { name: "Needs you" }).getByRole("listitem"),
    ).toHaveCount(5);
    await expect(
      card.getByRole("link", { name: /more in the Inbox$/ }),
    ).toHaveAttribute("href", /inbox\?factory=default$/);
    // No Foreman is asked.
    await expect(panel.getByText("Foreman is thinking")).toHaveCount(0);
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`report-${width}.png`),
      fullPage: true,
    });

    if (width > 390) {
      const id = /Conversation #(\d+)/.exec(
        (await panel.getAttribute("aria-label")) ?? "",
      )?.[1];
      await expect(
        page
          .locator(`#conversation-${id}`)
          .getByRole("region", { name: "Report of #default" }),
      ).toBeVisible();
    }

    // Needs you rows open their Work Item.
    const needsYou = card.getByRole("list", { name: "Needs you" });
    const first = needsYou.getByRole("listitem").first();
    const itemId = /#(\d+)/.exec((await first.textContent()) ?? "")?.[1];
    await first.getByRole("link", { name: "Open" }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${itemId}$`));
    expect(errors).toEqual([]);
  });
}

test("/report in a reply adds a card to that Conversation, and asks no Foreman", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
  // Its own Conversation, so no other spec's reply counts change.
  const started = await (
    await page.request.post("./api/f/default/conversations", {
      data: { message: "/report" },
    })
  ).json();
  const id = started.conversation.id as number;
  await page.goto(`./f/default/threads?conversation=${id}`);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const reply = panel.getByLabel(/^Reply/);
  await reply.fill("/report");
  await reply.press("Enter");
  await expect(
    panel.getByRole("region", { name: "Report of #default" }),
  ).toHaveCount(2, { timeout: 15_000 });
  await expect(panel.getByText("Foreman is thinking")).toHaveCount(0);
});
