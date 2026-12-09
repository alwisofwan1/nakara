import { expect, type Page, test } from "@playwright/test";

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

/**
 * Every visible text in the page, with its contrast against what is painted
 * behind it. Colours are read back through a canvas, so light-dark(),
 * color-mix() and translucent tokens all resolve the way the browser paints
 * them. Large text (24px, or 18.66px bold) needs 3:1, the rest 4.5:1.
 * Disabled controls and decorative (aria-hidden) text are exempt, as WCAG
 * allows.
 */
function lowContrastTexts(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No canvas");
    const rgba = (color: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (
      top: [number, number, number, number],
      below: [number, number, number],
    ): [number, number, number] => [
      top[0] * top[3] + below[0] * (1 - top[3]),
      top[1] * top[3] + below[1] * (1 - top[3]),
      top[2] * top[3] + below[2] * (1 - top[3]),
    ];
    const channel = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: [number, number, number]) =>
      0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const ratio = (
      a: [number, number, number],
      b: [number, number, number],
    ) => {
      const [x, y] = [luminance(a), luminance(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const failures: string[] = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const seen = new Set<Element>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !node.textContent?.trim()) continue;
      seen.add(el);
      if (
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      if (
        el.closest(
          ":disabled, [aria-disabled='true'], [aria-hidden='true'], .sr-only, [inert]",
        )
      )
        continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      // Paint the backgrounds from the root down to the element.
      const chain: Element[] = [];
      let opacity = 1;
      let skip = false;
      for (let e: Element | null = el; e; e = e.parentElement) {
        chain.unshift(e);
        const style = getComputedStyle(e);
        opacity *= Number(style.opacity);
        if (style.backgroundImage !== "none") skip = true;
      }
      if (skip) continue;
      // body paints an opaque bg-bg, so the start colour never shows.
      let behind: [number, number, number] = [255, 255, 255];
      for (const e of chain)
        behind = over(rgba(getComputedStyle(e).backgroundColor), behind);
      const style = getComputedStyle(el);
      const fg = rgba(style.color);
      const text = over([fg[0], fg[1], fg[2], fg[3] * opacity], behind);
      const size = Number.parseFloat(style.fontSize);
      const large =
        size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const value = ratio(text, behind);
      if (value < (large ? 3 : 4.5))
        failures.push(
          `${value.toFixed(2)}:1 "${node.textContent.trim().slice(0, 40)}" <${el.tagName.toLowerCase()} class="${el.className}">`,
        );
    }
    return failures;
  });
}

const pages = async (page: Page, project: string) => {
  const [run] = project === "dev" ? [4] : [2];
  return {
    inbox: "./inbox",
    factory: "./f/default/activity",
    item: `./items/${await itemId(page, "Support month and day names in cron")}`,
    run: `./runs/${run}`,
  };
};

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
    for (const [name, path] of Object.entries(
      await pages(page, testInfo.project.name),
    )) {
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
