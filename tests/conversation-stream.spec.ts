import { expect, type Page, test } from "@playwright/test";

// The e2e server's fake Foreman thinks for a moment, then streams its
// answer a word at a time (tests/server.ts). Asking and counting share the
// root server with the dev project, so only root and proxy run these.
const FINAL = "Two work items are open; none is blocked.";

async function ask(page: Page, question: string) {
  await page.goto("./f/default/threads");
  const composer = page.getByLabel("Ask the Foreman of #default");
  await composer.fill(question);
  await composer.press("Enter");
  await expect(page).toHaveURL(/\?conversation=\d+$/);
  const id = Number(new URL(page.url()).searchParams.get("conversation"));
  return page.getByRole("complementary", { name: `Conversation #${id}` });
}

test("the answer streams in as it is written, then shows once as the final message", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const panel = await ask(page, `Stream it (${testInfo.project.name})`);
  // From here on nothing reloads: the text arrives over the stream.
  let loads = 0;
  page.on("load", () => {
    loads++;
  });

  // Part of the answer, with a cursor, before the whole of it.
  const writing = panel.getByRole("article", { name: "Foreman is writing" });
  await expect(writing).toContainText("Two work");
  await expect(writing.locator(".stream-cursor")).toBeVisible();
  const partial = (await writing.locator(".message-text").textContent()) ?? "";
  expect(FINAL.startsWith(partial.trim())).toBe(true);
  expect(partial.trim().length).toBeLessThan(FINAL.length);
  // Tools show as they start.
  await expect(writing.getByRole("list", { name: "Tools used" })).toContainText(
    "list work items",
  );
  // While it writes, the send button is Stop.
  await expect(
    panel.getByRole("button", { name: "Stop the answer" }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("conversation-streaming.png"),
  });

  // Then the stored answer replaces it, once.
  const answers = panel.getByRole("article").filter({ hasText: FINAL });
  await expect(answers).toHaveCount(1, { timeout: 10_000 });
  await expect(writing).toHaveCount(0);
  await expect(panel.locator(".stream-cursor")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Send reply" })).toBeVisible();
  expect(loads).toBe(0);
  expect(errors).toEqual([]);
});

test("Stop ends the answer while it streams, and on a phone too", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await ask(page, `Stop it (${testInfo.project.name})`);
  const writing = panel.getByRole("article", { name: "Foreman is writing" });
  await expect(writing).toContainText("Two");
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).resolves.toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("conversation-streaming-390.png"),
    fullPage: true,
  });
  await panel.getByRole("button", { name: "Stop the answer" }).click();
  await expect(writing).toHaveCount(0);
  await expect(panel.getByText("Foreman is thinking")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Send reply" })).toBeVisible();
  // The fake Foreman writes no more once stopped.
  await page.waitForTimeout(1_500);
  await expect(
    panel.getByRole("article").filter({ hasText: FINAL }),
  ).toHaveCount(0);
});

test("an answer stopped by the Operator says so", async ({ page }) => {
  const { conversations } = await (
    await page.request.get("./api/f/harbor/conversations")
  ).json();
  const id = (conversations as { id: number; title: string }[]).find((c) =>
    c.title.startsWith("Which tide sources"),
  )?.id;
  await page.goto(`./f/harbor/threads?conversation=${id}`);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const stopped = panel
    .getByRole("article")
    .filter({ hasText: "Only NOAA so far" });
  await expect(stopped).toContainText("Stopped by you");
});
