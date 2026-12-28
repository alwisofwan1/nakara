import { expect, type Page, test } from "@playwright/test";
import type { ActivityDto, ItemViewDto, RunsDto } from "../src/web/api.ts";
import { backOf } from "./phone.ts";

// Search, Activity and the frame of the other pages on a phone
// (docs/specs/phone-redesign-3.md, 33 to 36).

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const search = async (page: Page) => {
  await page.getByRole("button", { name: "Search or ask" }).click();
  const dialog = page.getByRole("dialog", { name: "Search or ask" });
  const field = dialog.getByRole("combobox", { name: "Search or ask" });
  await expect(field).toBeFocused();
  return { dialog, field };
};

test("phone search: the field is at the foot, with recent work and the pages above", async ({
  page,
}) => {
  await page.goto("./home");
  const { dialog, field } = await search(page);
  await expect(dialog.getByText("Recent", { exact: true })).toBeVisible();
  const box = await field.boundingBox();
  expect(box?.y).toBeGreaterThan(844 - 90);
  for (const name of ["Needs you", "Activity", "Runs", "Connectors"])
    await expect(dialog.getByRole("option", { name, exact: true })).toHaveCount(
      1,
    );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await dialog.getByRole("option", { name: "Runs", exact: true }).click();
  await expect(page).toHaveURL(/\/runs$/);
  // The search took no entry of its own.
  await backOf(page).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("phone search: a question goes to the composer of the last factory, and is not sent", async ({
  page,
}) => {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") sent.push(request.url());
  });
  await page.goto("./f/harbor/threads");
  await expect(page.locator(".phone-channel")).toContainText("harbor");
  await page.goto("./home");
  const { dialog, field } = await search(page);
  await field.fill("Which tides are missing?");
  const first = dialog.getByRole("option").first();
  await expect(first).toContainText("Ask the Foreman of #harbor");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await field.press("Enter");
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  await expect(dialog).toHaveCount(0);
  const composer = page.getByLabel("Ask the Foreman of #harbor");
  await expect(composer).toHaveValue("Which tides are missing?");
  expect(sent.filter((url) => url.includes("/conversations"))).toEqual([]);
  // Taken once: a reload does not bring it again.
  await page.reload();
  await expect(composer).toHaveValue("");
});

test("phone search: a number is an item, words find work, and Clear empties the field", async ({
  page,
}) => {
  await page.goto("./home");
  const { dialog, field } = await search(page);
  await field.fill("#1");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await expect(dialog.getByRole("option")).toContainText("#1");
  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await field.fill("Smoke test work");
  await dialog.getByRole("option", { name: /Smoke test work item/ }).click();
  await expect(page).toHaveURL(/\/items\/\d+$/);
});

test("phone activity: what works now, then what ended today and yesterday", async ({
  page,
}) => {
  const ago = (days: number, hour: number) => {
    const at = new Date();
    at.setDate(at.getDate() - days);
    at.setHours(hour, 0, 0, 0);
    return at.toISOString();
  };
  await page.route(/\/api\/runs(\?|$)/, async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as RunsDto;
    const run = data.runs.find(({ itemId }) => itemId !== null);
    if (!run) throw new Error("The fixture has a run of a Work Item");
    const make = (id: number, more: Partial<typeof run>) => ({
      ...run,
      id,
      itemTitle: `Made up ${id}`,
      durationMs: 65_000,
      ...more,
    });
    await route.fulfill({
      json: {
        ...data,
        truncated: false,
        runs: [
          make(901, { status: "running", endedAt: null, durationMs: null }),
          make(902, { status: "queued", endedAt: null, durationMs: null }),
          make(903, { status: "failed", endedAt: ago(0, 0) }),
          make(904, { status: "succeeded", endedAt: ago(1, 9) }),
          make(905, { status: "succeeded", endedAt: ago(3, 9) }),
        ],
      } satisfies RunsDto,
    });
  });
  await page.route(/\/api\/f\/[^/]+\/items$/, async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as ActivityDto;
    const [item] = data.items;
    const closed = (
      id: number,
      stage: ItemViewDto["stage"],
      closedAt: string,
    ) => ({ ...item, id, stage, closedAt, title: `Closed ${id}` });
    await route.fulfill({
      json: {
        ...data,
        items: route.request().url().includes("/f/harbor/")
          ? [
              closed(801, "complete", ago(1, 11)),
              closed(802, "cancelled", ago(1, 8)),
            ]
          : [],
      },
    });
  });
  await page.goto("./home/activity");
  const rows = (name: string) =>
    page.getByRole("list", { name }).locator(".phone-list-text");
  await expect(rows("Working now")).toHaveCount(2);
  await expect(rows("Working now").nth(1)).toContainText(
    "waits for a free slot",
  );
  await expect(rows("Ended today")).toHaveCount(1);
  await expect(rows("Ended today")).toContainText("failed after 1m 5s");
  await expect(rows("Ended yesterday")).toHaveCount(3);
  for (const [index, text] of [
    "Work Item #801 complete",
    "done in 1m 5s",
    "Work Item #802 cancelled",
  ].entries())
    await expect(rows("Ended yesterday").nth(index)).toContainText(text);
  await expect(page.getByText("Made up 905")).toHaveCount(0);
  // The filter leaves out what other factories closed.
  await page.goto("./home/activity?factory=default");
  await expect(rows("Ended yesterday")).toHaveCount(1);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("phone pages: the name stands once, in the header, and controls fit a finger", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 360, height: 640 });
  for (const [path, name] of [
    ["runs", "Runs"],
    ["settings", "Settings"],
    ["setup", "Setup"],
    ["home/connectors", "Connectors"],
    ["f/harbor/definition", "Factory definition"],
    ["f/harbor/lessons", "Lessons"],
    ["f/harbor/connectors", "Connectors"],
    ["f/harbor/settings", "Settings"],
    ["f/harbor/blueprint", "Blueprint"],
  ] as const) {
    await page.goto(`./${path}`);
    await expect(page.locator(".phone-title")).toHaveText(name);
    const heading = page.getByRole("heading", { level: 1, name });
    await expect(heading).toHaveCount(1);
    expect((await heading.boundingBox())?.width, path).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => {
        const small = [
          ...document.querySelectorAll<HTMLElement>(
            "main :is(button:not([role=switch]), select, .input)",
          ),
        ].filter((e) => e.checkVisibility() && e.offsetHeight < 40);
        return {
          wide: document.documentElement.scrollWidth,
          small: small.map((e) => e.outerHTML.slice(0, 90)),
        };
      }),
      path,
    ).toEqual({ wide: 360, small: [] });
  }
});
