// The Foreman's status card on a phone, and what floats over the page (#43):
// the dock, the navigation and the toasts never cover each other.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { askInThread, newItem, overlaps, stopAnswer } from "./phone.ts";
import { archivedTalk } from "./talks.ts";

// Each walks many screens.
test.describe.configure({ timeout: 60_000 });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const cardOf = (page: Page) => page.locator(".status-card");

/** Every state the thread's status region says, in order. */
async function announcements(page: Page) {
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver(() => {
      const text = document.querySelector(
        '.status-region [role="status"]',
      )?.textContent;
      if (text && said.at(-1) !== text) said.push(text);
    }).observe(document, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { said: string[] }).said);
}

test("phone status: from the question to the stored answer, each state said once", async ({
  page,
}) => {
  const said = await announcements(page);
  await page.goto("./f/harbor/threads");
  await page.locator(".thread-composer-input").fill("How is the import?");
  await page.getByRole("button", { name: "Ask the Foreman" }).click();
  const card = cardOf(page);
  await expect(card).toContainText("Writing the answer", { timeout: 15_000 });
  await expect(card).toContainText("2 tools used");
  await expect(page.locator('[data-author="foreman"]')).toContainText(
    "Harbor here: the tide import is green.",
    { timeout: 15_000 },
  );
  await expect(card).toHaveCount(0);
  const heard = await said();
  expect(heard.at(-1)).toContain("Writing the answer");
  expect(heard.some((text) => text.includes("Work Items"))).toBe(true);
  // Once each, though the time beside them ticked meanwhile.
  expect(new Set(heard).size).toBe(heard.length);
  expect(heard.join()).not.toMatch(/\d:\d\d/);
  // Nothing of a file, a share done or a tool that runs "now".
  expect(heard.join()).not.toMatch(/%|\.ts|now/i);
});

test("phone status: the times are not read out, and motion is opacity and transform", async ({
  page,
}) => {
  await askInThread(page, "[slow] Look around");
  const card = cardOf(page);
  await expect(card).toHaveAttribute("data-kind", "working");
  await expect(card).toHaveAttribute("aria-hidden", "true");
  await expect(card.locator(".status-card-time")).toHaveText(/^\d+:\d\d$/);
  const properties = () =>
    card.evaluate((element) =>
      element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.playState === "running")
        .flatMap((animation) =>
          (animation.effect as KeyframeEffect)
            .getKeyframes()
            .flatMap((frame) => Object.keys(frame)),
        )
        .filter(
          (key) =>
            !["offset", "computedOffset", "easing", "composite"].includes(key),
        ),
    );
  await expect.poll(async () => (await properties()).length).toBeGreaterThan(0);
  expect(
    [...new Set(await properties())].filter(
      (key) => !["opacity", "transform", "scale", "rotate"].includes(key),
    ),
  ).toEqual([]);

  // Reduced motion: the same card and words, with nothing moving.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(card).toHaveAttribute("data-kind", "working");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((animation) => animation.playState === "running").length,
      ),
    )
    .toBe(0);
  await stopAnswer(page);
});

test("phone status: Stop ends the card and keeps the words", async ({
  page,
}) => {
  await askInThread(page, "[long] Say something");
  await expect(cardOf(page)).toContainText("Writing the answer", {
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Stop the answer" }).click();
  await expect(cardOf(page)).toHaveCount(0);
  await expect(page.locator('[data-author="foreman"]')).toContainText(
    "Stopped by you",
  );
});

test("phone status: a failed turn leaves one line and no card", async ({
  page,
}) => {
  await askInThread(page, "[fail] What now?");
  await expect(cardOf(page)).toBeVisible();
  const line = page.getByText(/^The Foreman could not answer/);
  await expect(line).toHaveCount(1, { timeout: 15_000 });
  await expect(cardOf(page)).toHaveCount(0);
});

test("phone status: a dead stream says Reconnecting, and a live one tells the truth again", async ({
  page,
}) => {
  test.setTimeout(90_000);
  let blocked = false;
  await page.route("**/api/events", (route) =>
    blocked ? route.abort() : route.continue(),
  );
  await page.clock.install();
  await askInThread(page, "[slow] Keep working");
  const card = cardOf(page);
  await expect(card).toHaveAttribute("data-kind", "working");
  // Offline ends the open stream; the clock then passes the watchdog's 35 s.
  blocked = true;
  await page.clock.fastForward(41_000);
  await expect(card).toHaveAttribute("data-kind", "reconnecting");
  await expect(card).toContainText("Reconnecting");
  await expect(
    page.getByRole("button", { name: "Stop the answer" }),
  ).toBeEnabled();
  blocked = false;
  await page.clock.fastForward(40_000);
  await expect(card).not.toHaveAttribute("data-kind", "reconnecting");
  await expect(page.locator('[data-author="foreman"]')).toContainText(
    "tide import is green",
    { timeout: 30_000 },
  );
  await expect(card).toHaveCount(0);
});

/**
 * A toast goes after 5 s; a slow machine needs longer to work beside one. So
 * its time runs longer, and stands once paused: nothing resumes it.
 */
const slowToasts = (page: Page) =>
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

/** One more toast: an archive that the route below refuses. */
async function archiveFails(page: Page) {
  await page.getByRole("button", { name: "Thread menu" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

/** Three failed archives: three toasts. */
async function threeToasts(page: Page) {
  await page.route("**/api/conversations/*/archive", (route) =>
    route.fulfill({
      status: 500,
      // Two lines of a toast at 360px.
      json: {
        error: {
          code: "internal",
          message: "Could not archive it: the disk of this machine is full",
        },
      },
    }),
  );
  for (const count of [1, 2, 3]) {
    await archiveFails(page);
    await expect(page.locator(".toast")).toHaveCount(count);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  }
}

/** What stands still. A toast lies over the scroller, whose foot leaves it room. */
const FLOATING = [
  ".phone-header",
  ".status-card",
  ".phone-chip",
  ".thread-composer-dock .thread-composer",
  ".conversation-reply",
  ".item-panel-foot .composer",
  ".bottom-nav",
  ".toast:nth-last-child(1 of .toast)",
];

test("phone stacking: a list with three toasts at 360px", async ({ page }) => {
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await askInThread(page, "[say] A row to archive");
  await page.getByRole("link", { name: "Back to Threads" }).click();
  await expect(page.locator(".phone-row").first()).toBeVisible();

  // The last row stands fully above the dock, without and with toasts.
  const clear = async () => {
    await page.evaluate(() => window.scrollTo(0, 1e6));
    await expect
      .poll(() =>
        page.evaluate(() => {
          const rows = [...document.querySelectorAll(".phone-row")];
          const foot = rows.at(-1)?.getBoundingClientRect().bottom ?? 0;
          const top = [".toast", ".thread-composer-dock"].map(
            (s) =>
              document.querySelector(s)?.getBoundingClientRect().top ??
              Number.POSITIVE_INFINITY,
          );
          return Math.min(...top) - foot;
        }),
      )
      .toBeGreaterThanOrEqual(0);
  };
  await clear();
  // The toasts of three failed archives come along from the thread.
  await page.goBack();
  await threeToasts(page);
  await page.getByRole("link", { name: "Back to Threads" }).click();
  await expect(page.locator(".bottom-nav")).toBeVisible();
  await expect(page.locator(".toast")).toHaveCount(3);
  await clear();
  expect(await overlaps(page, FLOATING)).toEqual([]);

  // A toast's Dismiss, then a page, both while toasts are still up.
  await page.getByRole("button", { name: "Dismiss" }).last().click();
  await expect(page.locator(".toast")).toHaveCount(2);
  await page
    .getByRole("navigation", { name: "Factory pages" })
    .getByRole("link", { name: "Activity" })
    .click();
  expect(await page.locator(".toast").count()).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/f\/harbor\/activity$/);
});

test("phone stacking: a working thread with files, long text and toasts at 360px", async ({
  page,
}) => {
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await askInThread(page, "[slow] Work on this");
  await expect(cardOf(page)).toHaveAttribute("data-kind", "working");
  await page.locator('.conversation-reply input[type="file"]').setInputFiles(
    Array.from({ length: 5 }, (_, i) => ({
      name: `a-file-with-a-long-name-${i}.log`,
      mimeType: "text/plain",
      buffer: Buffer.from(`file ${i}`),
    })),
  );
  await expect(
    page.getByRole("list", { name: "Files to send" }).getByRole("listitem"),
  ).toHaveCount(5);
  await page.getByLabel(/^Reply/).fill("A long reply. ".repeat(60));
  await threeToasts(page);
  expect(await overlaps(page, FLOATING)).toEqual([]);
  // The toasts' room does not push the composer off the short screen.
  expect(
    await page
      .locator(".conversation-reply")
      .evaluate((e) => e.getBoundingClientRect().bottom),
  ).toBeLessThanOrEqual(640);
  expect(
    await overlaps(page, [
      ".thread-panel > .phone-header",
      ".thread-panel-body",
      ".status-card",
      ".phone-chip",
      ".conversation-reply",
    ]),
  ).toEqual([]);
  await expect(cardOf(page)).toBeVisible();

  // The last message scrolls clear of everything docked,
  // while all three toasts stand.
  const gap = () =>
    page.evaluate(() => {
      const body = document.querySelector(".thread-panel-body");
      if (body) body.scrollTop = 1e6;
      const last = [
        ...document.querySelectorAll(".conversation-messages .message"),
      ].at(-1);
      const top = (selector: string) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box?.height ? box.top : Number.POSITIVE_INFINITY;
      };
      // The stack scrolls inside itself: its older toasts may be out of view.
      const tops = [
        Math.max(top(".toast"), top(".toast-viewport")),
        top(".status-card"),
        top(".phone-chip"),
        top(".conversation-reply"),
      ];
      return Math.min(...tops) - (last?.getBoundingClientRect().bottom ?? 0);
    });
  await expect.poll(gap).toBeGreaterThanOrEqual(0);
  await expect(page.locator(".toast")).toHaveCount(3);

  await page.getByRole("button", { name: "Dismiss" }).last().click();
  await expect(page.locator(".toast")).toHaveCount(2);
  const toast = page.locator(".toast").last();
  await page.getByRole("button", { name: "Stop the answer" }).click();
  expect(await toast.isVisible()).toBe(true);
  await expect(cardOf(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Send reply" }).click();
  expect(await toast.isVisible()).toBe(true);
  await expect(page.locator(".message-mine").last()).toContainText(
    "A long reply.",
  );

  // And with the toasts gone.
  await page.evaluate(() => {
    for (const close of document.querySelectorAll<HTMLElement>(".toast-close"))
      close.click();
  });
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect.poll(gap).toBeGreaterThanOrEqual(0);
});

/** The keyboard at 360 by 640px takes 300px, and the field has the focus. */
async function openKeyboard(page: Page, field: Locator) {
  await field.focus();
  await page.setViewportSize({ width: 360, height: 340 });
  await expect(page.locator(":root[data-keyboard]")).toHaveCount(1);
}

/**
 * With three toasts and the keyboard: the newest toast is whole, nothing
 * covers anything, and the composer's field and button can be used.
 */
async function clearWithToasts(page: Page, field: Locator, button: Locator) {
  const seen = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        [...document.querySelectorAll(selector)]
          .map((element) => element.getBoundingClientRect())
          .find(({ height }) => height > 0) as DOMRect;
      const toast = box(".toast:nth-last-child(1 of .toast)");
      const stack = box(".toast-viewport");
      return {
        // What the stack's own scroll cuts off counts as hidden.
        whole: toast.top >= stack.top && toast.bottom <= stack.bottom + 0.5,
        underHeader: stack.top - box(".phone-header").bottom >= -0.5,
        aboveDock:
          stack.bottom <=
          box(".thread-composer-dock, .thread-foot, .item-panel-foot").top +
            0.5,
      };
    });
  await expect
    .poll(seen)
    .toEqual({ whole: true, underHeader: true, aboveDock: true });
  expect(await overlaps(page, FLOATING)).toEqual([]);
  await expect(field).toBeFocused();
  // At least a line of the text, and the button, over the keyboard.
  const line = await field.evaluate((e) => {
    const { top, bottom } = e.getBoundingClientRect();
    const { paddingTop, lineHeight } = getComputedStyle(e);
    return {
      top,
      bottom,
      needs: Number.parseFloat(paddingTop) + Number.parseFloat(lineHeight),
    };
  });
  expect(line.bottom - line.top).toBeGreaterThan(line.needs - 1);
  const send = await button.boundingBox();
  if (!send) throw new Error("No button");
  expect(send.y).toBeGreaterThanOrEqual(line.top);
  expect(send.y + send.height).toBeLessThanOrEqual(340);
  await expect(page.locator(".toast")).toHaveCount(3);
}

const LONG_TEXT = "A long reply that wraps. ".repeat(40);

test("phone stacking: toasts over the keyboard in a working thread at 360px", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await askInThread(page, "[long] Keep writing");
  const field = page.getByLabel(/^Reply/);
  await openKeyboard(page, field);
  const compact = page.locator(".status-card[data-compact]");
  await expect(compact).toHaveCount(1);
  await threeToasts(page);
  // The menu took the focus; the Operator goes back to typing.
  await field.focus();
  await expect(compact).toHaveCount(1);
  const stop = page.getByRole("button", { name: "Stop the answer" });
  await clearWithToasts(page, field, stop);

  await field.fill(LONG_TEXT);
  await clearWithToasts(page, field, stop);
  expect((await compact.boundingBox())?.height).toBe(44);

  // The most a reply holds: files over the text.
  await page.locator('.conversation-reply input[type="file"]').setInputFiles(
    Array.from({ length: 5 }, (_, i) => ({
      name: `a-file-with-a-long-name-${i}.log`,
      mimeType: "text/plain",
      buffer: Buffer.from(`file ${i}`),
    })),
  );
  await expect(page.locator('.composer-file[data-state="ready"]')).toHaveCount(
    5,
  );
  await field.focus();
  await clearWithToasts(page, field, stop);

  // It works there: Stop keeps the field and the keyboard, and the newest
  // toast goes.
  await stop.click();
  await expect(cardOf(page)).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(page.locator(".toast")).toHaveCount(3);
  await page.getByRole("button", { name: "Dismiss" }).last().click();
  await expect(page.locator(".toast")).toHaveCount(2);
});

test("phone stacking: toasts over the keyboard in the list and a Work Item at 360px", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  const item = await newItem(page, "Phone keyboard and toasts");
  const talk = await archivedTalk(
    page,
    "harbor",
    "Toasts to come along",
    false,
  );
  await page.goto(`./f/harbor/threads?conversation=${talk}`);
  await openKeyboard(page, page.getByLabel(/^Reply/));
  await threeToasts(page);
  await page.getByRole("link", { name: "Back to Threads" }).click();

  const field = page.locator(".thread-composer-dock .thread-composer-input");
  const mode = page.getByRole("radiogroup", { name: "Composer" });
  await field.focus();
  await expect(page.locator(".bottom-nav")).toHaveCount(0);
  const ask = page.getByRole("button", { name: "Ask the Foreman" });
  await clearWithToasts(page, field, ask);
  await field.fill(LONG_TEXT);
  await clearWithToasts(page, field, ask);
  // New work has one more row.
  await mode.getByRole("radio", { name: "New work" }).click();
  await field.focus();
  await expect(
    page.getByRole("button", { name: /Repository, Budget/ }),
  ).toBeVisible();
  await clearWithToasts(
    page,
    field,
    page.getByRole("button", { name: "Start work item" }),
  );

  // Within the app, so the toasts come along.
  await page.evaluate((id) => {
    history.pushState({}, "", `/f/default/threads?item=${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, item);
  const message = page.getByLabel("Message the factory");
  await message.fill(LONG_TEXT);
  await clearWithToasts(
    page,
    message,
    page.getByRole("button", { name: "Send", exact: true }),
  );
});

test("phone stacking: toasts leave a Home thread its warning, header and reply at 360px", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("./home");
  await page.getByLabel("Ask in Home").fill("@harbor [long] Keep writing");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(cardOf(page)).toBeVisible();
  // Home warns of every factory: Lighthouse has no valid definition.
  const warning = page.locator("main .shell-alert").first();
  await expect(warning).toBeVisible();
  await threeToasts(page);
  const field = page.getByLabel("Reply in Home");
  await field.fill(LONG_TEXT);
  const stop = page.getByRole("button", { name: "Stop the answer" });
  await expect(stop).toBeInViewport({ ratio: 1 });
  const parts = [
    "main .shell-alert",
    ".toast-viewport",
    ...FLOATING.slice(0, -1),
  ];
  await expect.poll(() => overlaps(page, parts)).toEqual([]);
  await expect(page.locator(".toast").last()).toBeInViewport({ ratio: 1 });
  await expect(warning).toBeVisible();

  // Over the keyboard the warning leaves its room; the header still tells.
  await openKeyboard(page, field);
  await expect(warning).toBeHidden();
  await expect(
    page.getByRole("button", { name: /^System status/ }),
  ).toBeVisible();
  await clearWithToasts(page, field, stop);
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(warning).toBeVisible();
  await stopAnswer(page);
});

test("phone stacking: the dock follows a bottom inset that comes and goes at 360px", async ({
  page,
}) => {
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  // Enough rows to scroll, whatever other tests started in harbor.
  let id = 0;
  for (const title of ["Tide one", "Tide two", "Tide three", "Tide four"])
    id = await archivedTalk(page, "harbor", title, false);
  await page.goto("./f/harbor/threads");
  await expect(page.locator(`#conversation-${id}`)).toBeVisible();

  /** What the docked parts take, as the page was told and as they are. */
  const dock = () =>
    page.evaluate(() => {
      const height = (selector: string) =>
        document.querySelector<HTMLElement>(selector)?.offsetHeight ?? 0;
      return {
        told: Number.parseFloat(
          document.documentElement.style.getPropertyValue("--dock-height"),
        ),
        real:
          height(".thread-panel .thread-foot") ||
          height(".thread-composer-dock") + height(".bottom-nav-dock"),
      };
    });
  /** The feed's last row, against the composer; and the page, against its foot. */
  const foot = () =>
    page.evaluate(() => {
      const box = (element: Element | null | undefined) =>
        element?.getBoundingClientRect() ?? new DOMRect();
      const rows = document.querySelectorAll(".phone-row");
      const root = document.documentElement;
      return {
        covered:
          box([...rows].at(-1)).bottom >
          box(document.querySelector(".thread-composer")).top,
        scrolls: root.scrollHeight > innerHeight,
        // scrollHeight is a whole number; the page is not.
        atFoot: root.scrollHeight - innerHeight - scrollY <= 1,
      };
    });
  const atFoot = { covered: false, scrolls: true, atFoot: true };
  // The page holds its foot by itself; the inset comes only once the dock is
  // measured, as when a phone's browser folds its bar away.
  await expect.poll(foot).toEqual(atFoot);
  const before = await dock();
  expect(before.told).toBe(before.real);
  const inset = await page.addStyleTag({
    content: ":root { --safe-bottom: 34px !important }",
  });
  await expect
    .poll(dock)
    .toEqual({ told: before.told + 34, real: before.real + 34 });
  await expect.poll(foot).toEqual(atFoot);
  const nav = await page
    .locator(".bottom-nav-item")
    .evaluateAll((items) =>
      Math.max(...items.map((i) => i.getBoundingClientRect().bottom)),
    );
  expect(nav).toBeLessThanOrEqual(640 - 34);
  await inset.evaluate((style) => (style as Element).remove());
  await expect.poll(dock).toEqual(before);
  await expect.poll(foot).toEqual(atFoot);

  // In a thread too: a toast stands over the reply, not on it.
  await page.locator(`#conversation-${id}`).getByRole("link").first().click();
  await expect(page.getByLabel(/^Reply/)).toBeVisible();
  await threeToasts(page);
  await expect.poll(async () => (await dock()).told).toBeGreaterThan(0);
  const reply = await dock();
  await page.addStyleTag({
    content: ":root { --safe-bottom: 34px !important }",
  });
  await expect
    .poll(dock)
    .toEqual({ told: reply.told + 34, real: reply.real + 34 });
  await expect.poll(() => overlaps(page, FLOATING)).toEqual([]);
  await expect(page.locator(".toast")).toHaveCount(3);
});
