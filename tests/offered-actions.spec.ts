import { expect, test } from "@playwright/test";

// Doing what a Foreman's answer offers. It changes the root server's data,
// so the dev project, which shares it, skips it.
test("offered actions: one press archives, a delete asks once more", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "dev", "Shares the root server");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { conversations } = await (
    await page.request.get("./api/f/quarry/conversations")
  ).json();
  const { id } = (conversations as { id: number; title: string }[]).find(
    (c) => c.title === "Clean up what is unused",
  ) ?? { id: 0 };
  await page.goto(`./f/quarry/threads?conversation=${id}`);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const actions = panel.getByRole("list", { name: "Offered actions" });
  await actions.getByText("What it touches").first().click();
  await expect(actions.getByText("Old hello")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("offered-actions.png") });

  // Permanent: the first press only asks.
  await actions.getByRole("button", { name: "Delete 2 Conversations" }).click();
  await expect(actions.getByText("deleted for good")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("offered-delete.png") });
  await actions.getByRole("button", { name: "Keep" }).click();
  await actions.getByRole("button", { name: "Delete 2 Conversations" }).click();
  await actions
    .getByRole("button", { name: "Delete 2 Conversations permanently" })
    .click();
  await expect(
    panel.getByText("Deleted 2 Conversations permanently."),
  ).toBeVisible();
  await actions.getByRole("button", { name: "Archive 1 Conversation" }).click();
  await expect(panel.getByText("Archived 1 Conversation.")).toBeVisible();
  await expect(actions.getByText("Done")).toHaveCount(2);

  // 390px: nothing scrolls sideways; done stays done after a reload.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(actions.getByText("Done")).toHaveCount(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("offered-done.png") });
  expect(errors).toEqual([]);
});
