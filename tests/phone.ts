// What the phone tests share (#43): the fixture's threads, and the checks a
// phone's layout must pass.
import { expect, type Page } from "@playwright/test";

/** The smallest viewport the app supports, and a common phone. */
export const PHONES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
];

/** Ask harbor's Foreman; tests/server.ts reads the marks in the question. */
export async function ask(page: Page, message: string): Promise<number> {
  const started = await page.request.post("./api/f/harbor/conversations", {
    data: { message },
  });
  expect(started.ok()).toBe(true);
  return ((await started.json()).conversation as { id: number }).id;
}

/** Ask in an open harbor thread's own composer, so no step of the turn is missed. */
export async function askInThread(page: Page, message: string) {
  await page.goto("./f/harbor/threads");
  await page.locator(".thread-composer-input").fill(message);
  await page.getByRole("button", { name: "Ask the Foreman" }).click();
  await expect(page).toHaveURL(/conversation=\d+/);
  // The address changes first: until then Back is still the feed's.
  await expect(page.locator(".phone-thread-title")).toBeVisible();
}

/**
 * End the open thread's answer. The fixture's [slow] and [long] turns outlive
 * the test that asked, and other specs would see them running.
 */
export async function stopAnswer(page: Page) {
  await page.getByRole("button", { name: "Stop the answer" }).click();
  await expect(page.locator(".work-line")).toHaveCount(0);
}

/**
 * A Work Item of the default factory that no other test uses. It names no
 * automation: an automation's pane lists its 5 newest items, and tests/shell.spec.ts
 * looks for the fixture's own there.
 */
export async function newItem(page: Page, title: string): Promise<number> {
  const created = await page.request.post("./api/f/default/items", {
    data: {
      title,
      request: `The request of ${title}.`,
      repo: "acme/gadgets",
      budgetUsd: 5,
      requester: "alwi",
    },
  });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { id: number }).id;
}

/**
 * Nothing scrolls the page sideways: each element that spills is walked up to
 * a box that clips or scrolls it, and the page itself stays at 0.
 */
export async function noSidewaysScroll(page: Page) {
  const seen = await page.evaluate(async () => {
    const root = document.documentElement;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    let left = 0;
    // Row by row, from the top to the foot.
    for (let y = 0; y < root.scrollHeight; y += innerHeight / 2) {
      window.scrollTo(1000, y);
      await frame();
      left = Math.max(left, window.scrollX);
    }
    for (const row of document.querySelectorAll(
      ".phone-row, .thread-post, .conversation-messages > *, .conversation > *",
    )) {
      row.scrollIntoView({ block: "center" });
      root.scrollLeft = 1000;
      left = Math.max(left, root.scrollLeft, window.scrollX);
    }
    // A thread or a pane that scrolls by itself must not go sideways either.
    for (const box of document.querySelectorAll(
      "main, main .thread-panel, main .thread-panel-body",
    )) {
      box.scrollLeft = 1000;
      left = Math.max(left, box.scrollLeft);
    }
    return { left, scroll: root.scrollWidth, client: root.clientWidth };
  });
  expect(seen.left).toBe(0);
  expect(seen.scroll).toBeLessThanOrEqual(seen.client);
}

/** Whether any two of these boxes cover each other, by more than a pixel. */
export async function overlaps(page: Page, selectors: string[]) {
  return page.evaluate((list) => {
    const boxes = list.flatMap((selector) => {
      // The list stays behind an open thread, hidden: the shown one counts.
      const box = [...document.querySelectorAll(selector)]
        .map((element) => element.getBoundingClientRect())
        .find(({ height }) => height > 0);
      return box ? [{ selector, box }] : [];
    });
    return boxes.flatMap(({ selector: a, box: x }, index) =>
      boxes.slice(index + 1).flatMap(({ selector: b, box: y }) => {
        const across = Math.min(x.right, y.right) - Math.max(x.left, y.left);
        const down = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
        return across > 1 && down > 1 ? [`${a} and ${b}: ${down}px`] : [];
      }),
    );
  }, selectors);
}

/** A phone's Back, from any page that is not over the bar. */
export const backOf = (page: Page) =>
  page
    .getByRole("link", { name: "Back", exact: true })
    .filter({ visible: true });

/** Open a page of the factory from its channel's details. */
export async function channelPage(page: Page, name: string) {
  await page.locator(".phone-channel").click();
  await page
    .getByRole("navigation", { name: "Factory pages" })
    .getByRole("link", { name })
    .click();
}

/** Go to a path of the app without a reload, so its toasts come along. */
export const within = (page: Page, path: string) =>
  page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);

/** Pick an entry of a menu that a button opens. */
export async function pick(page: Page, button: string, entry: string | RegExp) {
  await page.getByRole("button", { name: button, exact: true }).click();
  await page.getByRole("menuitem", { name: entry }).click();
}

/**
 * A toast goes after 5 s; a slow machine needs longer to work beside one. So
 * its time runs longer, and stands once paused: nothing resumes it.
 */
export const slowToasts = (page: Page) =>
  page.addInitScript(() => {
    const after = window.setTimeout;
    window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
      after(
        run,
        ms === 5000 ? 60_000 : ms,
        ...rest,
      )) as typeof window.setTimeout;
    for (const type of ["focus", "focusout", "pointerleave"])
      window.addEventListener(
        type,
        (event) => {
          const { target } = event;
          if (
            target === window ||
            (target instanceof Element &&
              (target.closest(".toast-viewport") ||
                target.querySelector(":scope > .toast-viewport")))
          )
            event.stopImmediatePropagation();
        },
        { capture: true },
      );
  });

/** The page comes back to the front and asks for its data again, until `seen`. */
export const asksAgain = (page: Page, seen: () => boolean) =>
  // A request already on its way is not sent twice: then once more.
  expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect.poll(seen, { timeout: 1000 }).toBe(true);
  }).toPass();
