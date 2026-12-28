import { expect, type Page, test } from "@playwright/test";

/** Fixture items are found by title: other specs add items to the shared server. */
async function itemId(page: Page, title: string): Promise<number> {
  const response = await page.request.get("./api/f/default/items");
  const { items } = (await response.json()) as {
    items: { id: number; title: string }[];
  };
  const item = items.find((i) => i.title === title);
  if (!item) throw new Error(`Missing fixture item: ${title}`);
  return item.id;
}

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

// Read-only: the specs look at fixture items and send nothing.
for (const theme of ["light", "dark"] as const)
  test(`agents speak in their own voice, with presence, in the ${theme} theme at desktop and 390px`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    const said =
      "Names are not supported today; parseCron throws on MON. Small, single file.";
    const specItem = await itemId(page, "Support month and day names in cron");
    const liveItem = await itemId(page, "Verify the retry flow");

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });

      // A finished Agent Run: its report's summary, once, as the agent.
      await page.goto(`./items/${specItem}`);
      const conversation = page.getByRole("region", { name: "Conversation" });
      const triage = conversation
        .getByRole("article")
        .filter({ has: page.getByText("triage", { exact: true }) });
      await expect(triage).toHaveCount(1);
      await expect(triage.locator(".message-tag")).toHaveText("claude · opus");
      await expect(triage.locator(".message-avatar")).toHaveClass(
        /bg-agent-triage/,
      );
      await expect(triage.locator(".message-text")).toHaveText(said);
      await expect(conversation.getByText(said)).toHaveCount(1);
      // The run card stays attached to the agent's message.
      if (width === 390)
        await expect(triage.locator(".run-line")).toContainText(
          "Run succeeded",
        );
      else {
        await expect(triage.locator(".run-card")).toContainText(
          "triage · claude opus",
        );
        await expect(triage.locator(".run-card")).toContainText("Succeeded");
        await expect(
          triage.getByRole("link", { name: "View log →" }),
        ).toBeVisible();
      }
      // The Foreman's own messages keep the Foreman's voice.
      await expect(
        conversation
          .getByRole("article")
          .filter({ hasText: "Picked up the issue." }),
      ).toContainText("Foreman");
      expect(await noOverflow(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`agent-message-${theme}-${width}.png`),
        fullPage: true,
      });

      // A live run: the agent is working, in the thread and the sidebar.
      await page.goto(`./items/${liveItem}`);
      const verify = conversation
        .getByRole("article")
        .filter({ has: page.getByText("verify", { exact: true }) });
      if (width === 390)
        await expect(verify.locator(".run-line")).toHaveText(
          /^verify is working · \d+(s|m|h \d+m) · \$\d+\.\d\d$/,
        );
      else
        await expect(verify.locator(".working-line")).toHaveText(
          /^verify is working · \d+(s|m|h \d+m)$/,
        );
      await expect(verify.locator(".message-tag")).toHaveText("codex");

      // The sidebar; on a phone, Home lists who works.
      if (width !== 390) {
        const sidebar = page.locator(".desktop-sidebar");
        const atWork = sidebar
          .locator("section")
          .filter({
            has: page.getByRole("heading", { name: "Agents at work" }),
          })
          .getByRole("link")
          .filter({ hasText: `verify · #${liveItem}` });
        await expect(atWork).toContainText("working");
        await sidebar.screenshot({
          path: testInfo.outputPath(`sidebar-${theme}-${width}.png`),
        });
      }

      // The mention list: working on this item, or wakes on mention.
      await page.getByRole("button", { name: "Mention an agent" }).click();
      const list = page.getByRole("listbox", { name: "Agents" });
      await expect(
        list.getByRole("option").filter({ hasText: "@verify" }),
      ).toContainText("working");
      await expect(
        list.getByRole("option").filter({ hasText: "@review" }),
      ).toContainText("wakes on mention");
      await expect(
        list.getByRole("option").filter({ hasText: "@review" }),
      ).not.toContainText(/\bworking\b/);
      expect(await noOverflow(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`presence-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
    }
    expect(errors).toEqual([]);
  });
