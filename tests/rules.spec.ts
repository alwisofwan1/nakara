import { expect, type Page, test } from "@playwright/test";

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("Proposed rules: evidence, approve into factory.yaml, refuse, undo and the check's limits", async ({
  page,
}, testInfo) => {
  // The dev project shares the root project's server: only one changes Harbor.
  test.skip(testInfo.project.name === "dev");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./inbox?factory=harbor");
  const news = page.getByRole("list", { name: "Proposed rules" });
  await expect(news).toContainText(
    "3 rules wait for you. Nakara applied 1 branch rule, and you can undo it.",
  );
  if (testInfo.project.name === "root") {
    await page.screenshot({ path: testInfo.outputPath("rules-inbox.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("./inbox?factory=harbor");
    await expect(news).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("rules-inbox-390.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await news.getByRole("link", { name: "Look at the rules" }).click();
  await expect(page).toHaveURL(/\/f\/harbor\/settings#settings-rules$/);
  const box = page.getByRole("region", { name: "Proposed rules" });
  const waiting = box.getByRole("list", { name: "Rules that wait for you" });
  await expect(waiting.getByText("uv sync npm ci")).toBeVisible();
  await expect(waiting).toContainText("tide/README.md: “Run uv sync first”");
  await expect(waiting).toContainText("Guess");
  await expect(box.getByRole("status")).toContainText("It cost $0.42.");
  await expect(box).toContainText("The container may lack");
  if (testInfo.project.name === "root") {
    for (const [name, width] of [
      ["desktop", 1440],
      ["390", 390],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await box.scrollIntoViewIfNeeded();
      expect(await noOverflow(page)).toBe(true);
      await box.screenshot({ path: testInfo.outputPath(`rules-${name}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  await waiting.getByRole("button", { name: /^Approve setup of/ }).click();
  await expect(
    page.locator(".toast").getByText("Rule approved", { exact: true }),
  ).toBeVisible();
  await expect(waiting.getByRole("button", { name: /^Refuse/ })).toHaveCount(2);

  // The Foreman's own proposal names its Work Item and what it saw.
  const own = waiting
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: /^Foreman, #/ }) });
  await expect(own).toContainText("release");
  await expect(own).toContainText("The release notes come from there.");
  await own.getByRole("button", { name: /^Refuse base branch/ }).click();
  await expect(own).toHaveCount(0);
  // It is in factory.yaml now: the repository's own form shows it.
  await expect(
    page
      .getByRole("region", { name: "Repositories", exact: true })
      .getByLabel("Setup")
      .first(),
  ).toHaveValue("uv sync\nnpm ci");

  await waiting
    .getByRole("button", { name: /^Refuse meta repository/ })
    .click();
  await expect(waiting).toHaveCount(0);
  await box.getByRole("button", { name: /^Undo branch name of/ }).click();
  await expect(
    box.getByRole("list", { name: "Rules Nakara applied" }),
  ).toHaveCount(0);

  const limit = box.getByLabel("Most one check may cost ($)");
  await expect(limit).toHaveValue("2");
  await limit.fill("3.5");
  await box.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.locator(".toast").getByText("Rules check saved", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(limit).toHaveValue("3.5");

  await box.getByRole("button", { name: "Check again" }).click();
  await expect(box.getByRole("alert")).toContainText("Harbor is paused.");
  expect(errors).toEqual([]);
});
