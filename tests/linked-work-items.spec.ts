import { expect, type Locator, type Page, test } from "@playwright/test";
import { pick } from "./phone.ts";

// Linked Work Items across factories (#148).

const conversationId = async (page: Page, title: string) => {
  const { conversations } = await (
    await page.request.get("./api/f/default/conversations")
  ).json();
  const found = (conversations as { id: number; title: string }[]).find(
    (c) => c.title === title,
  );
  if (!found) throw new Error(`No Conversation "${title}"`);
  return found.id;
};

for (const width of [1440, 390]) {
  test(`Create both makes linked Work Items in two factories, and each page shows the other, at ${width}px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    const id = await conversationId(page, "Balances in harbor");
    await page.goto(`./f/default/threads?conversation=${id}`);
    const panel = page.getByRole("complementary", {
      name: `Conversation #${id}`,
    });

    // The offer lists both, in order.
    await panel
      .getByRole("button", { name: "Make them Work Items (2, linked)" })
      .click();
    const draft = panel.getByRole("form", { name: "Draft Linked Work Items" });
    await expect(draft).toContainText("1 · Starts at once");
    const then = draft.getByRole("list", { name: "The other Work Items" });
    await expect(then).toContainText("Show balances in harbor");
    await expect(then).toContainText("#harbor");
    const first = `Expose the balances API (${width})`;
    await draft.getByLabel("Title").fill(first);
    await expect(then).toContainText(`Waits for 1. ${first}`);
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`linked-draft-${width}.png`),
      fullPage: true,
    });
    await draft.getByRole("button", { name: "Create both" }).click();

    const created = panel
      .getByRole("listitem")
      .filter({ hasText: `Created #` })
      .filter({ hasText: first });
    await expect(created).toHaveCount(1);
    const [, apiId, uiId] =
      /Created #(\d+) .*#(\d+) Show balances in harbor, which waits for it/.exec(
        (await created.textContent()) ?? "",
      ) ?? [];

    // The waiting one says what it waits for, and links to it.
    await page.goto(`./items/${uiId}`);
    const note = page.getByRole("note");
    await expect(note).toContainText("I start when its PR merges.");
    await expect(note.getByRole("listitem")).toHaveText(
      `default #${apiId} · not merged yet${first}`,
    );
    await expect(
      note.getByRole("button", { name: /^Go on without it/ }),
    ).toHaveCount(0);
    // Its status names what it waits on, not the Operator.
    if (width === 390) await pick(page, "Thread menu", "Details");
    await expect(
      page.getByRole("complementary", { name: "Properties" }),
    ).toContainText(`Waits for default #${apiId}`);
    await page.screenshot({
      path: testInfo.outputPath(`linked-waiting-${width}.png`),
      fullPage: true,
    });
    if (width === 390) await page.keyboard.press("Escape");
    await note.getByRole("link", { name: `default #${apiId}` }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${apiId}$`));
    // And the first shows what waits for it. The URL changes before the page.
    await expect(
      page.getByRole("heading", { level: 1, name: first }),
    ).toBeVisible();
    if (width === 390) await pick(page, "Thread menu", "Details");
    await expect(
      page.getByRole("link", { name: `harbor #${uiId}` }).first(),
    ).toBeVisible();
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).resolves.toBe(true);
    expect(errors).toEqual([]);
  });
}

for (const width of [1440, 390]) {
  test(`a graph of 8 with the longest titles is drafted, made, and goes on without only the part that closed, at ${width}px (#46)`, async ({
    page,
  }, testInfo) => {
    // Five pages, each with the longest titles.
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    /** Nothing scrolls sideways: not the page, nor `region` with each of its rows in view. */
    const fits = async (region: Locator) => {
      for (const row of await region.getByRole("listitem").all())
        await row.scrollIntoViewIfNeeded();
      expect(
        await region.evaluate((element) => {
          const wide: string[] = [];
          for (let at: Element | null = element; at; at = at.parentElement)
            if (at.scrollLeft !== 0 || at.scrollWidth > at.clientWidth)
              wide.push(`${at.tagName}.${at.className}`);
          return wide;
        }),
      ).toEqual([]);
    };
    const shot = (name: string) =>
      page.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`) });

    const id = await conversationId(page, "Split the ledger into parts");
    await page.goto(`./f/default/threads?conversation=${id}`);
    const panel = page.getByRole("complementary", {
      name: `Conversation #${id}`,
    });
    await panel
      .getByRole("button", { name: "Make them Work Items (8, linked)" })
      .click();
    const draft = panel.getByRole("form", { name: "Draft Linked Work Items" });
    const rows = draft
      .getByRole("list", { name: "The other Work Items" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(7);
    await expect(draft).toContainText("1 · Starts at once");
    await expect(rows.nth(3)).toContainText("5 · Release notes");
    await expect(rows.nth(3)).toContainText("Starts at once");
    await expect(rows.nth(6)).toContainText(
      /Waits for 2\. Merged part .*, 3\. Open part .*, 4\. Unbroken/,
    );
    await expect(draft).toContainText(
      "The 2 that start at once share the run slots and the Daily Budget",
    );
    await fits(draft);
    await draft.getByText("1 · Starts at once").scrollIntoViewIfNeeded();
    await shot("graph-draft-top");
    await draft
      .getByRole("button", { name: "Create all 8" })
      .scrollIntoViewIfNeeded();
    await shot("graph-draft-end");

    const answer = page.waitForResponse(
      (r) => r.url().endsWith("/work-items") && r.request().method() === "POST",
    );
    await draft.getByRole("button", { name: "Create all 8" }).click();
    const { items } = (await (await answer).json()) as {
      items: { id: number }[];
    };
    const [, merged, open, closing, , , , last] = items.map((i) => i.id);
    await expect(
      panel.getByText(`which waits for #${merged}, #${open} and #${closing}`),
    ).toBeVisible();
    await fits(panel.getByRole("list", { name: "Messages" }));

    // The thread list names one it waits for, and counts the rest not merged.
    await page.goto("./f/default/threads");
    const post = page.locator(`#thread-${last}`);
    await expect(post).toContainText(`Waits for default #${open} and 1 more`);
    await post.scrollIntoViewIfNeeded();
    await fits(post);
    await shot("graph-threads");

    // Cancel one that it waits for, on its own page.
    await page.goto(`./items/${closing}`);
    if (width === 390) await pick(page, "Thread menu", "Cancel");
    else
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Cancel work item" })
      .click();
    await expect(page.getByLabel("Message the factory")).toHaveCount(0);

    await page.goto(`./items/${last}`);
    const note = page.getByRole("note");
    const link = (n: number | undefined) =>
      note.getByRole("listitem").filter({ hasText: `#${n} ·` });
    await expect(link(merged)).toContainText("· merged");
    await expect(link(open)).toContainText("· not merged yet");
    await expect(link(closing)).toContainText("· closed without merging");
    const goOn = note.getByRole("button", { name: /^Go on without it/ });
    await expect(goOn).toHaveCount(1);
    if (width === 390) await pick(page, "Thread menu", "Details");
    await expect(
      page.getByRole("complementary", { name: "Properties" }),
    ).toContainText("Linked Work Item closed");
    if (width === 390) await page.keyboard.press("Escape");
    await fits(note);
    await expect(goOn).toBeInViewport();
    await shot("graph-closed");

    // Going on without it removes only that one, also after a reload.
    await link(closing)
      .getByRole("button", { name: /^Go on without it/ })
      .click();
    await expect(note.getByRole("listitem")).toHaveCount(2);
    await page.reload();
    await expect(note.getByRole("listitem")).toHaveCount(2);
    await expect(link(merged)).toContainText("· merged");
    await expect(link(open)).toContainText("· not merged yet");
    await expect(goOn).toHaveCount(0);
    if (width === 390) await pick(page, "Thread menu", "Details");
    await expect(
      page.getByRole("complementary", { name: "Properties" }),
    ).toContainText(`Waits for default #${open}`);
    if (width === 390) await page.keyboard.press("Escape");
    await fits(note);
    await shot("graph-went-on");
    expect(errors).toEqual([]);
  });
}
