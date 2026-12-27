import { expect, type Page, test } from "@playwright/test";

/**
 * Elements that reach past the viewport's right edge without a scrolling
 * box to hold them: the frame clips them, so the page would not scroll
 * sideways but would cut them off.
 */
const overflowing = (page: Page) =>
  page.evaluate(() => {
    const scrolls = (el: Element) =>
      /auto|scroll/.test(getComputedStyle(el).overflowX);
    const held = (el: Element) => {
      for (
        let p = el.parentElement;
        p && p.tagName !== "MAIN";
        p = p.parentElement
      )
        if (scrolls(p)) return true;
      return false;
    };
    const out: string[] = [];
    for (const el of document.querySelectorAll(".workspace *")) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.right <= innerWidth + 1) continue;
      if (getComputedStyle(el).position === "fixed" || held(el)) continue;
      out.push(
        `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} ${Math.round(rect.right)}`,
      );
    }
    return out.slice(0, 5);
  });

test("the shell on a phone: no rail, no sidebar, and a frame to the edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./inbox");
  await expect(page.locator(".bottom-nav")).toBeVisible();
  await expect(page.locator(".desktop-rail")).toBeHidden();
  await expect(page.locator(".sidebar-column")).toBeHidden();
  const frame = await page
    .locator(".frame")
    .evaluate((el) => [
      getComputedStyle(el).borderTopLeftRadius,
      getComputedStyle(el).marginRight,
    ]);
  expect(frame).toEqual(["0px", "0px"]);
  // Wide again, the rail returns.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator(".bottom-nav")).toHaveCount(0);
  await expect(page.locator(".desktop-rail")).toBeVisible();
});

test("no page scrolls or spills sideways at 390px", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  const { items } = await (
    await page.request.get("./api/f/default/items")
  ).json();
  const item = items.find(
    (i: { needsYou: { kind: string } }) => i.needsYou.kind !== "none",
  ).id;
  const { runs } = await (await page.request.get("./api/runs")).json();
  const pages = [
    "home",
    "all",
    "home/activity",
    "inbox",
    "runs",
    `runs/${runs[0].id}`,
    "setup",
    "settings",
    `items/${item}`,
    "f/default/threads",
    `f/default/threads?item=${item}`,
    "f/default/activity",
    "f/default/blueprint",
    "f/default/agents",
    "f/default/agents/implement",
    "f/default/automations",
    "f/default/definition",
    "f/default/settings",
  ];
  for (const path of pages) {
    await page.goto(`./${path}`);
    await expect(page.locator("main")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: /^Loading/ }),
    ).toHaveCount(0);
    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        { message: `${path} scrolls sideways` },
      )
      .toBe(true);
    expect(await overflowing(page), `${path} spills past the edge`).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath(`${path.replace(/[/?=]/g, "-")}.png`),
      fullPage: true,
    });
  }
  expect(errors).toEqual([]);
});
