import { expect, type Page, test } from "@playwright/test";
import type { InboxEntryDto } from "../src/web/inbox.ts";

// Needs you, Catch up and Undo on a phone (docs/specs/phone-redesign-3.md, 20
// to 32). The Inbox here is made up, and no decision reaches the server: other
// tests need what waits there to wait.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

type Sent = { path: string; body: unknown };

/** The Inbox with these entries, and every decision sent from the page. */
async function inbox(page: Page) {
  const items = (
    (await (await page.request.get("./api/f/default/items")).json()) as {
      items: { id: number; title: string }[];
    }
  ).items;
  const idOf = (title: string) => {
    const item = items.find((i) => i.title.startsWith(title));
    if (!item) throw new Error(`The fixture has ${title}`);
    return item.id;
  };
  const entry = (
    title: string,
    kind: InboxEntryDto["kind"],
    hour: number,
    more: Partial<InboxEntryDto> = {},
  ): InboxEntryDto => ({
    kind,
    itemId: idOf(title),
    factory: "default",
    title,
    label: "",
    summary: `${title} waits.`,
    at: `2026-12-01T0${hour}:00:00.000Z`,
    chips: [],
    costUsd: 1,
    prUrl: null,
    approval: null,
    recent: [],
    ...more,
  });
  const approval = (id: number, options: string[] = []) => ({
    id,
    prompt: `What ${id} asks.`,
    refUrl: null,
    options,
  });
  const world = {
    entries: [
      entry("Retry failed work items", "pr", 1),
      entry("Support month and day names", "spec", 4, {
        approval: approval(901),
      }),
      entry("Retry the last agent", "question", 3, {
        approval: approval(902, ["Re-run the review", "Go back"]),
      }),
      entry("Smoke test work item", "failed", 2, { label: "Run failed" }),
    ],
    sent: [] as Sent[],
    /** The status the server gives to a decision. */
    status: 200,
    add: (title: string) =>
      world.entries.push(entry(title, "spec", 9, { approval: approval(903) })),
  };
  await page.route(/\/api\/inbox(\?|$)/, (route) =>
    route.fulfill({
      json: {
        entries: world.entries,
        reach: [],
        budget: [
          {
            factory: "default",
            spentUsd: 5,
            capUsd: 5,
            resetsAt: "2026-12-29T00:00:00.000Z",
          },
        ],
        lessons: [],
        logins: [],
        connectors: [],
        rules: [],
        counts: { all: 5, question: 1, spec: 1, pr: 1, failed: 1 },
      },
    }),
  );
  await page.route(/\/api\/(approvals|items)\//, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const path = new URL(request.url()).pathname.replace(/^.*\/api/, "");
    world.sent.push({ path, body: request.postDataJSON() });
    if (world.status !== 200)
      return route.fulfill({
        status: world.status,
        json: { error: { code: "policy", message: "It was already decided." } },
      });
    // What was decided no longer waits.
    world.entries = world.entries.filter(
      (e) =>
        path !== `/approvals/${e.approval?.id}` &&
        path !== `/items/${e.itemId}/retry` &&
        path !== `/items/${e.itemId}/merge`,
    );
    return route.fulfill({ json: { ok: true } });
  });
  return world;
}

const undo = (page: Page) =>
  page.getByRole("button", { name: "Undo", exact: true });
const titles = (page: Page, list: string) =>
  page.getByRole("list", { name: list }).locator(".need-title");
const card = (page: Page) => page.getByRole("article");
const count = (page: Page) => page.locator(".catch-up-count");

/** Away from the page, as when the Operator opens another app. */
const hide = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });

test("needs you: what holds an agent comes first, and the filters show only what is there", async ({
  page,
}) => {
  await inbox(page);
  await page.goto("./inbox");
  await expect(titles(page, "An agent waits on these")).toHaveText([
    "Smoke test work item",
    "Retry the last agent",
    "Support month and day names",
  ]);
  await expect(titles(page, "Ready when you are")).toHaveText([
    "Retry failed work items",
  ]);
  // A merge needs its thread, or a card: never from the list.
  await expect(
    page.getByRole("link", { name: "Review and merge" }),
  ).toHaveAttribute("href", /\/f\/default\/threads\?item=\d+$/);
  await expect(page.getByRole("button", { name: /Merge PR/ })).toHaveCount(0);
  await expect(page.getByText("Daily budget reached")).toBeVisible();

  const chips = page.getByRole("group", { name: "Filter by kind" });
  await expect(chips.getByRole("button")).toHaveText([
    "All 4",
    "Questions 1",
    "Specs 1",
    "Merge 1",
    "Paused 1",
  ]);
  await chips.getByRole("button", { name: "Specs 1" }).click();
  await expect(page.locator(".need-title")).toHaveText([
    "Support month and day names",
  ]);
  await expect(page.getByText("Daily budget reached")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("needs you: Undo sends nothing, and without it the decision goes once", async ({
  page,
}) => {
  const world = await inbox(page);
  await page.goto("./inbox");
  const spec = page.locator(".need", { hasText: "Support month" });
  await spec.getByRole("button", { name: "Approve Spec" }).click();
  await expect(page.locator(".toast")).toContainText("Approving the Spec");
  await expect(spec).toHaveCount(0);
  await undo(page).click();
  await expect(spec).toBeVisible();
  await page.waitForTimeout(5500);
  expect(world.sent).toEqual([]);

  // Again, with no Undo: the words change only once the server confirmed.
  await spec.getByRole("button", { name: "Approve Spec" }).click();
  await expect(page.getByText("Spec approved")).toHaveCount(0);
  await expect(page.locator(".toast")).toContainText("Spec approved", {
    timeout: 8000,
  });
  await expect(undo(page)).toHaveCount(0);
  expect(world.sent).toEqual([
    { path: "/approvals/901", body: { decision: "approve", answer: "" } },
  ]);
  await expect(spec).toHaveCount(0);
});

test("needs you: hidden, the page sends what it holds, once; a new decision sends the one before", async ({
  page,
}) => {
  const world = await inbox(page);
  await page.goto("./inbox");
  await page.getByRole("button", { name: "Go back" }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect
    .poll(() => world.sent)
    .toEqual([
      {
        path: "/approvals/902",
        body: { decision: "answer", answer: "Go back" },
      },
    ]);
  await hide(page);
  await expect.poll(() => world.sent.length).toBe(2);
  expect(world.sent[1]?.path).toMatch(/^\/items\/\d+\/retry$/);
  await page.waitForTimeout(5500);
  expect(world.sent.length).toBe(2);
});

test("needs you: a decision the server refuses comes back, with the reason", async ({
  page,
}) => {
  const world = await inbox(page);
  world.status = 409;
  await page.goto("./inbox");
  const spec = page.locator(".need", { hasText: "Support month" });
  await spec.getByRole("button", { name: "Approve Spec" }).click();
  await expect(spec).toHaveCount(0);
  await expect(page.locator(".toast.bad")).toContainText(
    "It was already decided.",
    { timeout: 8000 },
  );
  await expect(spec).toBeVisible();
  expect(world.sent.length).toBe(1);
});

test("catch up: one card at a time, Undo goes back to its card, and the end tells what happened", async ({
  page,
}) => {
  const world = await inbox(page);
  await page.goto("./home");
  await page.getByRole("link", { name: /^4 decisions wait for you/ }).click();
  await expect(page).toHaveURL(/\/catch-up$/);
  await expect(count(page)).toHaveText("Decision 1 of 4");
  await expect(card(page)).toContainText("Smoke test work item");
  await expect(card(page).getByRole("heading")).toBeFocused();
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);

  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(count(page)).toHaveText("Decision 2 of 4");
  await undo(page).click();
  await expect(count(page)).toHaveText("Decision 1 of 4");
  await expect(card(page)).toContainText("Smoke test work item");
  await page.getByRole("button", { name: "Skip for now" }).click();

  await expect(card(page)).toContainText("What 902 asks.");
  await card(page).getByRole("button", { name: "Re-run the review" }).click();
  await expect(count(page)).toHaveText("Decision 3 of 4");
  // What arrives does not move the cards.
  world.add("Verify the retry flow");
  await page.getByRole("button", { name: "Approve Spec" }).click();
  await expect(card(page)).toContainText("Retry failed work items");
  await page.getByRole("button", { name: "Merge PR #14" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Merge PR #14" })
    .click();

  await expect(
    page.getByRole("heading", { name: "That is the round" }),
  ).toBeFocused();
  await expect(
    page.getByRole("list", { name: "Decided" }).getByRole("listitem"),
  ).toHaveCount(3);
  await expect(page.locator(".catch-up-end-text")).toHaveText(
    "1 decision you skipped stays in Needs you. 1 new one arrived meanwhile.",
  );
  await expect(page.getByRole("list", { name: "Decided" })).toContainText(
    "Spec approved",
    { timeout: 8000 },
  );
  expect(world.sent.map(({ path }) => path.replace(/\d+(?=\/)/, "N"))).toEqual([
    "/approvals/902",
    "/items/N/merge",
    "/approvals/901",
  ]);
  await page.getByRole("link", { name: "Back to Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("catch up: a swipe to the left passes a card and sends nothing", async ({
  page,
}) => {
  const world = await inbox(page);
  await page.goto("./catch-up");
  await expect(count(page)).toHaveText("Decision 1 of 4");
  // By touch: a mouse also selects text, and then drags it.
  const touch = await page.context().newCDPSession(page);
  const swipe = async (dx: number, dy = 0) => {
    const box = await card(page).boundingBox();
    if (!box) throw new Error("A card is on screen");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 8; step++)
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + (dx * step) / 8, y: y + (dy * step) / 8 }],
      });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };
  // Too short, to the right, and up: the card stays.
  await swipe(-60);
  await swipe(160);
  await swipe(-40, -200);
  await expect(count(page)).toHaveText("Decision 1 of 4");
  expect(await card(page).evaluate((e) => e.style.transform)).toBe("");
  for (const next of [
    "Decision 2 of 4",
    "Decision 3 of 4",
    "Decision 4 of 4",
  ]) {
    await swipe(-180);
    await expect(count(page)).toHaveText(next);
  }
  await swipe(-180);
  await expect(page.locator(".catch-up-end-text")).toHaveText(
    "4 decisions you skipped stay in Needs you.",
  );
  await page.waitForTimeout(5500);
  expect(world.sent).toEqual([]);
});

test("catch up: Back from the thread is the same card, and one decided elsewhere says so", async ({
  page,
}) => {
  const world = await inbox(page);
  await page.goto("./catch-up");
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(card(page)).toContainText("Support month and day names");
  // Request changes opens the thread with its field ready for them.
  await page.getByRole("link", { name: "Request changes" }).click();
  await expect(page.getByLabel("What should change")).toBeVisible();
  world.entries = world.entries.filter((e) => e.kind !== "spec");
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(count(page)).toHaveText("Decision 3 of 4");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect(card(page).getByRole("status")).toContainText(
    "This no longer waits for you.",
  );
  await expect(page.getByRole("button", { name: "Approve Spec" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Next" }).click();
  await expect(count(page)).toHaveText("Decision 4 of 4");
  // A desktop has the Inbox for it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page).toHaveURL(/\/inbox/);
});

test("catch up: a long card scrolls, and the decision stays in reach at 360px", async ({
  page,
}) => {
  const world = await inbox(page);
  const [, spec] = world.entries;
  if (spec?.approval) spec.approval.prompt = "A long Spec. ".repeat(300);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("./catch-up");
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(card(page)).toContainText("A long Spec.");
  for (const name of ["Approve Spec", "Skip for now"])
    await expect(page.getByRole("button", { name })).toBeInViewport({
      ratio: 1,
    });
  const link = page.getByRole("link", { name: "Open the thread" });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport();
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ]),
  ).toEqual([360, 640]);
  // The notice with Undo covers neither the decision nor Skip.
  await page.getByRole("button", { name: "Approve Spec" }).click();
  await expect(count(page)).toHaveText("Decision 4 of 4");
  const toast = await page.locator(".toast").boundingBox();
  const foot = await page.locator(".catch-up-foot").boundingBox();
  expect((toast?.y ?? 0) + (toast?.height ?? 0)).toBeLessThanOrEqual(
    (foot?.y ?? 0) + 1,
  );
});
