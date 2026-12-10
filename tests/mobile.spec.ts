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

test("drawer: opens from the menu, closes on scrim, Escape and navigation", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./inbox");

  // The top bar: menu, a 34px search icon and a compact New work button.
  const trigger = page.getByRole("button", { name: "Open navigation menu" });
  const search = page.getByRole("button", {
    name: "Search or jump to",
    exact: true,
  });
  await expect(trigger).toBeVisible();
  const box = await search.boundingBox();
  expect([box?.width, box?.height]).toEqual([34, 34]);
  await expect(page.getByRole("button", { name: "New work" })).toBeVisible();
  // The rail and sidebar are off-canvas, and the frame loses its radius.
  await expect(page.locator(".desktop-rail")).toBeHidden();
  await expect(page.locator(".sidebar-column")).toBeHidden();
  const frame = await page
    .locator(".frame")
    .evaluate((el) => [
      getComputedStyle(el).borderTopLeftRadius,
      getComputedStyle(el).marginRight,
    ]);
  expect(frame).toEqual(["0px", "0px"]);

  // Opening: the drawer lies within the screen and holds the focus.
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await trigger.click();
  await expect(drawer).toBeVisible();
  // Once it has slid in.
  await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(0);
  const area = await drawer.boundingBox();
  expect((area?.x ?? 0) + (area?.width ?? 0)).toBeLessThanOrEqual(390);
  await expect(drawer.getByRole("navigation", { name: "Main" })).toBeVisible();
  await expect(
    drawer.getByRole("navigation", { name: "Factories" }),
  ).toBeVisible();
  expect(
    await drawer.evaluate((el) => el.contains(document.activeElement)),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("drawer-390.png") });

  // A tap on the scrim closes it, and focus returns to the menu button.
  await page.mouse.click(380, 420);
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Escape closes it.
  await trigger.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  // Navigating closes it: a rail page, then a factory.
  await trigger.click();
  await drawer.getByRole("link", { name: "Runs" }).click();
  await expect(page).toHaveURL(/\/runs$/);
  await expect(drawer).toHaveCount(0);
  await trigger.click();
  await drawer
    .getByRole("navigation", { name: "Factories" })
    .getByRole("link", { name: "harbor", exact: true })
    .click();
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  await expect(drawer).toHaveCount(0);

  // Wide again, the menu button hides and the rail returns.
  await trigger.click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeHidden();
  await expect(page.locator(".desktop-rail")).toBeVisible();
  expect(errors).toEqual([]);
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
