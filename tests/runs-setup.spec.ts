import { expect, type Page, test } from "@playwright/test";
import type { RunsDto, SetupDto } from "../src/web/api.ts";

// Runs and Setup in the page frame (#115), at desktop and phone widths in both
// themes. Read-only, so every project shares the fixture.

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const theme of ["light", "dark"]) {
  test(`runs: every run with its filters and links, ${theme}`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      // Other specs add runs to the shared fixture: every run the API listed
      // before the page loaded must be on it.
      const api: RunsDto = await (await page.request.get("./api/runs")).json();
      await page.goto("./runs");
      await expect(
        page.getByRole("heading", { name: "Runs", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByText(/^Every Foreman Turn and Agent Run/),
      ).toBeVisible();
      const list = page.getByRole("list", { name: "Runs" });
      const rows = list.getByRole("listitem");
      await expect(rows.first()).toBeVisible();
      expect(await rows.count()).toBeGreaterThanOrEqual(api.runs.length);
      for (const run of api.runs) {
        const row = rows.filter({
          has: page.getByRole("link", {
            name: `${run.agent} run #${run.id}`,
            exact: true,
          }),
        });
        // Each row links to its run (the row's link) and to its work item;
        // a Conversation Turn names its Conversation, which has no page yet.
        await expect(
          row.getByRole("link", { name: `${run.agent} run #${run.id}` }),
        ).toHaveAttribute("href", new RegExp(`/runs/${run.id}$`));
        if (run.itemId === null)
          await expect(row.locator(".run-cell-title")).toHaveText(
            `Conversation ${run.conversation?.title}`,
          );
        else
          await expect(
            row.getByRole("link", { name: `#${run.itemId} ${run.itemTitle}` }),
          ).toHaveAttribute("href", new RegExp(`/items/${run.itemId}$`));
      }
      expect(api.runs.some((run) => run.conversation !== null)).toBe(true);
      // The status is a glyph with its word for screen readers.
      const live = rows.filter({ hasText: "Live run item" }).first();
      await expect(live.getByText("Running", { exact: true })).toBeAttached();

      const head = page.locator(".run-head");
      const visible = async (label: string) =>
        head.getByText(label, { exact: true }).isVisible();
      if (width === 1440) {
        // A header row of uppercase labels over every column.
        for (const label of [
          "Agent",
          "Work Item",
          "Factory",
          "Started",
          "Duration",
        ]) {
          await expect(head.getByText(label, { exact: true })).toBeVisible();
        }
        await expect(head.getByText("Factory")).toHaveCSS(
          "text-transform",
          "uppercase",
        );
        await expect(head.getByText("Factory")).toHaveCSS("font-size", "11px");
        await expect(live.locator(".run-cell-started")).toBeVisible();
        await expect(live.locator(".run-cell-factory")).toBeVisible();
        // The content keeps to the page width.
        const box = await page.locator(".page-in").boundingBox();
        expect(box?.width).toBeLessThanOrEqual(1080);
      } else {
        // Below 900px: status, title, duration and the chevron.
        expect(await visible("Work Item")).toBe(true);
        expect(await visible("Duration")).toBe(true);
        expect(await visible("Agent")).toBe(false);
        expect(await visible("Factory")).toBe(false);
        expect(await visible("Started")).toBe(false);
        await expect(live.locator(".run-cell-started")).toBeHidden();
        await expect(live.locator(".run-cell-factory")).toBeHidden();
        await expect(live.locator(".run-cell-duration")).toBeVisible();
        await expect(live.locator(".run-chevron")).toBeVisible();
        expect(await noHorizontalScroll(page)).toBe(true);
      }
      await page.screenshot({
        path: testInfo.outputPath(`runs-${width}-${theme}.png`),
        fullPage: true,
      });

      // Today's filters stay: status links, the agent and factory selects.
      const status = page.getByRole("navigation", { name: "Filter by status" });
      for (const name of [
        "All",
        "Running",
        "Queued",
        "Failed",
        "Succeeded",
        "Cancelled",
        "Interrupted",
      ]) {
        await expect(
          status.getByRole("link", { name, exact: true }),
        ).toBeVisible();
      }
      await expect(
        status.getByRole("link", { name: "All", exact: true }),
      ).toHaveAttribute("data-selected", "true");
      await status.getByRole("link", { name: "Running", exact: true }).click();
      await expect(page).toHaveURL(/status=running/);
      await expect(
        status.getByRole("link", { name: "Running", exact: true }),
      ).toHaveAttribute("data-selected", "true");
      await expect(
        status.getByRole("link", { name: "All", exact: true }),
      ).not.toHaveAttribute("data-selected");
      await expect(live).toBeVisible();
      for (const row of await rows.all()) {
        await expect(row.getByText("Running", { exact: true })).toBeAttached();
      }
      await expect(page.getByLabel("Agent")).toBeVisible();
      await expect(page.getByLabel("Factory", { exact: true })).toBeVisible();
      expect(await noHorizontalScroll(page)).toBe(true);
    }
    expect(errors).toEqual([]);
  });

  test(`setup: every check, failing ones with their fix, ${theme}`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    // The checks probe the host (Docker, tokens), so one round can take a while.
    test.setTimeout(120_000);
    const setup: SetupDto = await (
      await page.request.get("./api/setup")
    ).json();
    const toFix = setup.counts.fail + setup.counts.warn;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("./setup");
      await expect(
        page.getByRole("heading", { name: "Setup", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByText(/^What this Nakara instance needs to run\./),
      ).toContainText(toFix ? "a fix." : "Everything is in place.", {
        timeout: 30_000,
      });
      const rows = page.locator(".check-row");
      await expect(rows).toHaveCount(setup.checks.length, { timeout: 30_000 });
      for (const check of setup.checks) {
        const group = page.getByRole("region", { name: check.group });
        const row = group
          .locator(".check-row")
          .filter({ hasText: check.title })
          .first();
        await expect(row).toBeVisible();
        // Details may carry a time that moves between requests.
        await expect(row).toContainText(check.detail.replace(/\d.*$/s, ""));
        // A 30px tile leads each check.
        const tile = row.locator(".check-tile");
        const box = await tile.boundingBox();
        expect(box?.width).toBe(30);
        expect(box?.height).toBe(30);
        if (check.state === "ok") {
          await expect(tile.getByText("OK", { exact: true })).toBeAttached();
        } else {
          await expect(
            row.getByText(
              check.state === "fail" ? "Broken" : "Needs attention",
              { exact: true },
            ),
          ).toBeVisible();
          if (check.fix) await expect(row).toContainText(`Fix: ${check.fix}`);
        }
      }
      await expect(
        page.getByRole("button", { name: "Check again" }),
      ).toBeVisible();
      if (width === 390) expect(await noHorizontalScroll(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`setup-${width}-${theme}.png`),
        fullPage: true,
      });
    }
    expect(errors).toEqual([]);
  });
}
