import { expect, type Page, test } from "@playwright/test";

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

const lesson = (id: number, lines: string[], recurrences = 0) => ({
  id,
  lines,
  mistake: `The mistake behind lesson ${id}.`,
  recurrences,
  approvedAt: "2026-12-09T07:14:23.086Z",
  itemId: 10 + id,
  suggestCheck: id === 1,
});

test("Lessons: edit one, join two, remove one, and the room left", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let lessons = [
    lesson(1, [
      "Send the revision returned by the last save.",
      "Test two saves in a row without a refetch.",
    ]),
    lesson(2, ["Test the shown and hidden cases of every UI condition."], 2),
    lesson(3, ["A held revision is replaced only by a later one.", "Test it."]),
  ];
  let posted: unknown = null;
  await page.route("**/api/f/default/lessons", (route) =>
    route.fulfill({
      json: {
        lessons,
        loose: ["By hand."],
        used: lessons.length + 1,
        cap: 50,
        chars: 8915,
        maxChars: 12000,
      },
    }),
  );
  await page.route("**/api/f/default/lessons/change", async (route) => {
    const change = route.request().postDataJSON() as {
      ids: number[];
      lines: string[];
    };
    posted = change;
    lessons = lessons.flatMap((l) =>
      !change.ids.includes(l.id)
        ? [l]
        : change.lines.length && l.id === change.ids[0]
          ? [{ ...l, lines: change.lines }]
          : [],
    );
    await route.fulfill({ json: { ok: true } });
  });
  // Reached from the factory's Configure menu.
  await page.goto("./f/default/activity");
  await page.getByRole("button", { name: /^Configure/ }).click();
  await page.getByRole("menuitem", { name: "Lessons" }).click();
  await expect(page).toHaveURL(/\/f\/default\/lessons$/);
  const list = page.getByRole("list", { name: "Lessons" });
  const rows = list.locator("> li");
  await expect(rows).toHaveCount(3);
  await expect(
    page.getByText("4 of 50 lessons · 8,915 of 12,000 characters"),
  ).toBeVisible();
  // The most repeated first.
  await expect(rows.first()).toContainText("Came back 2 times");
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await noOverflow(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`lessons-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await rows.first().getByRole("button", { name: /^Edit/ }).click();
  const text = page.getByLabel(/^Lines for every agent/);
  await text.fill("a\nb\nc\nd");
  await expect(page.getByText("this has 4")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  await text.fill("Test every UI condition.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(rows.first()).toContainText("Test every UI condition.");
  expect(posted).toEqual({ ids: [2], lines: ["Test every UI condition."] });

  await list.getByRole("checkbox", { name: /^Select: Send/ }).check();
  await expect(
    page.getByRole("button", { name: "Join into one" }),
  ).toBeDisabled();
  await list.getByRole("checkbox", { name: /^Select: A held/ }).check();
  await page.getByRole("button", { name: "Join into one" }).click();
  const join = page.getByRole("region", { name: "Join lessons" });
  // Every line to start from; the Operator cuts it to three.
  await expect(join.getByLabel(/^Lines for/)).toHaveValue(
    /^Send[\s\S]*Test it\.$/,
  );
  await expect(
    join.getByRole("button", { name: "Join", exact: true }),
  ).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("lessons-join.png") });
  await join.getByLabel(/^Lines for/).fill("Send the last save's revision.");
  await join.getByRole("button", { name: "Join", exact: true }).click();
  await expect(rows).toHaveCount(2);
  expect(posted).toEqual({
    ids: [1, 3],
    lines: ["Send the last save's revision."],
  });

  await rows
    .last()
    .getByRole("button", { name: /^Remove/ })
    .click();
  await rows.last().getByRole("button", { name: "Remove lesson" }).click();
  await expect(rows).toHaveCount(1);
  expect(posted).toEqual({ ids: [1], lines: [] });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});
