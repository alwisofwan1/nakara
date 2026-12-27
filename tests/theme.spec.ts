import { expect, type Page, test } from "@playwright/test";
import { lowContrastTexts } from "./contrast.ts";

/** Fixture items are found by title: other specs add items to the shared server. */
async function itemId(page: Page, title: string): Promise<number> {
  const response = await page.request.get("./api/f/default/items");
  const { items } = (await response.json()) as {
    items: { id: number; title: string }[];
  };
  const item = items.find((i) => i.title === title);
  if (!item) throw new Error(`Missing fixture item: ${title}`);
  return item.id;
}

const pages = async (page: Page) => ({
  inbox: "./inbox",
  factory: "./f/default/activity",
  item: `./items/${await itemId(page, "Support month and day names in cron")}`,
  run: "./runs/2",
});

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme} theme: tokens, fonts and 4.5:1 text on the main pages`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    const foreign: string[] = [];
    page.on("request", (request) => {
      if (
        !request
          .url()
          .startsWith(new URL(testInfo.project.use.baseURL ?? "").origin)
      )
        foreign.push(request.url());
    });
    for (const [name, path] of Object.entries(await pages(page))) {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        await expect(page.locator("h1").first()).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        expect(
          await page.evaluate(() =>
            document.fonts.check('14px "Geist Variable"'),
          ),
        ).toBe(true);
        expect(await lowContrastTexts(page), `${name} at ${width}px`).toEqual(
          [],
        );
        await page.screenshot({
          path: testInfo.outputPath(`${name}-${scheme}-${width}.png`),
          fullPage: true,
        });
      }
    }
    expect(foreign).toEqual([]);
  });
}

test("data-theme on the root overrides the OS theme", async ({ page }) => {
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("./inbox");
  await expect(page.locator("h1").first()).toBeVisible();
  expect(await background()).toBe("rgb(17, 16, 21)");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  expect(await background()).toBe("rgb(255, 255, 255)");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  expect(await background()).toBe("rgb(17, 16, 21)");
});
