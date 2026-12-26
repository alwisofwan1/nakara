import { expect, test } from "./base-path.ts";

const pages = {
  workspace: [
    "home",
    "home/connectors",
    "inbox",
    "runs",
    "runs/2",
    "items/1",
    "setup",
    "settings",
    "factories/new",
  ],
  factory: [
    "f/default/threads",
    "f/default/activity",
    "f/default/blueprint",
    "f/default/agents",
    "f/default/agents/review",
    "f/default/automations",
    "f/default/connectors",
    "f/default/definition",
    "f/default/settings",
  ],
};

for (const [group, paths] of Object.entries(pages))
  test(`every ${group} page opens by its own URL and links inside the base path @proxy`, async ({
    page,
    baseURL,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const base = baseURL ?? "";
    const { origin } = new URL(base);
    let checked = 0;
    for (const path of paths) {
      await page.goto(`./${path}`);
      await expect(page.locator("main")).toBeVisible();
      await expect(
        page.getByRole("status").filter({ hasText: /^Loading/ }),
      ).toHaveCount(0);
      await expect(page.getByText("Page not found.")).toHaveCount(0);
      const links = await page
        .locator("a[href]")
        .evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
      const ours = links.filter((url) => new URL(url).origin === origin);
      checked += ours.length;
      expect(
        ours.filter((url) => !url.startsWith(base)),
        `${path} links outside the base path`,
      ).toEqual([]);
    }
    expect(checked).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
