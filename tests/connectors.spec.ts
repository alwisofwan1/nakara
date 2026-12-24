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
  await expect(
    page
      .getByRole("tablist", { name: "Factory pages" })
      .getByRole("button", { name: /^Configure/ }),
  ).toHaveAttribute("data-active", "true");
  await expect(
    page.getByText("None yet. Add one from the catalog below."),
  ).toBeVisible();
  const catalog = page.locator(".connector-catalog > li");
  // Eight entries, the MCP Registry (#243) and a custom server.
  await expect(catalog).toHaveCount(10);
  for (const title of ["GitHub", "Sentry", "Linear", "Notion", "Grafana"])
    await expect(catalog.getByText(title, { exact: true })).toBeVisible();
  await expect(
    page.getByText(/This factory's definition lives in its repository/),
  ).toBeVisible();
  for (const add of await catalog.getByRole("button", { name: "Add" }).all())
    await expect(add).toBeDisabled();
  await expect(catalog.getByRole("button", { name: "Browse" })).toBeDisabled();
  if (testInfo.project.name !== "dev")
    await page.screenshot({
      path: testInfo.outputPath("connectors.png"),
      fullPage: true,
    });
  expect(errors).toEqual([]);
});

test("Home's Connectors lists the catalog across factories and adds to the ones Nakara manages (#188)", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./home");
  await page
    .getByRole("navigation", { name: "Workspace" })
    .first()
    .getByRole("link", { name: "Connectors" })
    .click();
  await expect(page).toHaveURL(/\/home\/connectors$/);
  await expect(
    page.getByRole("heading", { name: "Connectors", exact: true }),
  ).toBeVisible();
  const sentry = page.locator(".connector-card", { hasText: "Sentry" });
  await expect(sentry.getByText("In no factory.")).toBeVisible();
  await sentry.getByRole("button", { name: "Add to factories…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add Sentry" });
  await expect(dialog).toBeVisible();
  // Harbor's definition lives in its folder: Nakara does not write it.
  await expect(dialog.getByRole("checkbox", { name: /harbor/ })).toBeDisabled();
  await expect(
    dialog.getByRole("checkbox", { name: "search_issues" }),
  ).toBeChecked();
  if (testInfo.project.name !== "dev")
    await page.screenshot({
      path: testInfo.outputPath("home-connectors.png"),
    });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(errors).toEqual([]);
});
