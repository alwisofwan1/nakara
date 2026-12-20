import { expect, test } from "@playwright/test";

// See tests/server.ts: Harbor keeps its definition in a folder (repo mode),
// so its Connectors tab is read only.

test("the Connectors tab lists the catalog and, for a repository-owned definition, writes nothing (#188)", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./f/harbor/connectors");
  await expect(
    page.getByRole("heading", { name: "Connectors", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: /Connectors/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByText("None yet. Add one from the catalog below."),
  ).toBeVisible();
  const catalog = page.locator(".connector-catalog > li");
  await expect(catalog).toHaveCount(9);
  for (const title of ["GitHub", "Sentry", "Linear", "Notion", "Grafana"])
    await expect(catalog.getByText(title, { exact: true })).toBeVisible();
  await expect(
    page.getByText(/This factory's definition lives in its repository/),
  ).toBeVisible();
  for (const add of await catalog.getByRole("button", { name: "Add" }).all())
    await expect(add).toBeDisabled();
  if (testInfo.project.name !== "dev")
    await page.screenshot({
      path: testInfo.outputPath("connectors.png"),
      fullPage: true,
    });
  expect(errors).toEqual([]);
});
