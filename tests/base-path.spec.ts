import { expect, test } from "./base-path.ts";

for (const path of [
  "home",
  "home/connectors",
  "inbox",
  "runs",
  "runs/2",
  "items/1",
  "setup",
  "settings",
  "factories/new",
  "f/default/threads",
  "f/default/activity",
  "f/default/blueprint",
  "f/default/agents",
  "f/default/agents/review",
  "f/default/automations",
  "f/default/connectors",
  "f/default/definition",
  "f/default/settings",
])
  test(`/${path} opens by its own URL and links inside the base path @proxy`, async ({
    page,
    baseURL,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`./${path}`);
    await expect(page.locator("main")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: /^Loading/ }),
    ).toHaveCount(0);
    await expect(page.getByText("Page not found.")).toHaveCount(0);
    const base = baseURL ?? "";
    const links = await page
      .locator("a[href]")
      .evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
    const ours = links.filter(
      (url) => new URL(url).origin === new URL(base).origin,
    );
    // The wizard has no shell, and so no links.
    if (path !== "factories/new") expect(ours).not.toEqual([]);
    expect(ours.filter((url) => !url.startsWith(base))).toEqual([]);
    expect(errors).toEqual([]);
  });
