import { appendFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

type Detail = {
  id: number;
  title: string;
  conversation: { kind: string; id: number; status?: string }[];
  card: { kind: string; run?: { id: number } };
  logPath?: string;
};

/** Fixture items: one whose conversation holds a finished run, one with a live run. */
async function pick(page: Page) {
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: { id: number }[] };
  let finished: Detail | undefined;
  let live: Detail | undefined;
  for (const { id } of items) {
    const item = (await (
      await page.request.get(`./api/items/${id}`)
    ).json()) as Detail;
    if (!finished && item.conversation.some((e) => e.status === "succeeded"))
      finished = item;
    // A running agent run with a log to stream.
    if (!live && item.card.kind === "live") {
      const run = (await (
        await page.request.get(`./api/runs/${item.card.run?.id}`)
      ).json()) as { status: string; logPath: string | null };
      if (run.status === "running" && run.logPath)
        live = { ...item, logPath: run.logPath };
    }
    if (finished && live) break;
  }
  if (!finished || !live) throw new Error("The fixture has both kinds of run");
  return { finished, live };
}

test("conversation: days, messages, events and run cards that open", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { finished, live } = await pick(page);
  const conversation = page.getByRole("region", { name: "Conversation" });

  for (const theme of ["light", "dark"]) {
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`./items/${finished.id}`);
      // A day separator, the creation as an event line, then every entry.
      await expect(conversation.locator(".day-separator").first()).toHaveText(
        "Today",
      );
      await expect(conversation.locator(".event-line").first()).toContainText(
        "Created from",
      );
      const shown = finished.conversation.filter((e) => e.kind !== "approval");
      // A live run is its agent's message too.
      await expect(conversation.getByRole("article")).toHaveCount(
        shown.length + (finished.card.kind === "live" ? 1 : 0),
      );
      // Messages present on load do not rise in.
      await expect(conversation.locator(".rise-in")).toHaveCount(0);
      // A finished run is a card inside its agent's message.
      const run = finished.conversation.find((e) => e.status === "succeeded");
      // On a phone it is one line, whose link shows once it is open.
      const phone = width === 390;
      const card = phone
        ? conversation.locator('.run-line[data-status="succeeded"]').first()
        : conversation.locator(".run-card").filter({
            has: page.locator(`a[href$="/runs/${run?.id}"]`),
          });
      const head = card.locator(phone ? ".run-line-head" : ".run-head");
      await expect(head).toHaveAttribute("aria-expanded", "false");
      await expect(head).toContainText(/succeeded/i);
      await expect(head).toContainText(/\$\d+\.\d\d/);
      await expect(card.getByRole("log")).toHaveCount(0);
      await head.click();
      await expect(head).toHaveAttribute("aria-expanded", "true");
      await expect(card.getByRole("log", { name: "Run log" })).toBeVisible();
      await expect(
        card.getByRole("link", { name: phone ? "Open run" : "View log →" }),
      ).toHaveAttribute("href", new RegExp(`/runs/${run?.id}$`));
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
      await head.click();
      await expect(head).toHaveAttribute("aria-expanded", "false");
      await expect(card.getByRole("log")).toHaveCount(0);
      // Last: a full page screenshot makes the window 1 by 1 for a moment,
      // which is a phone's layout, and the desktop's then starts afresh.
      await head.click();
      await expect(card.getByRole("log", { name: "Run log" })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`conversation-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }

  // A live run: its card shows it running, and its log streams while open.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`./items/${live.id}`);
  const runId = live.card.run?.id;
  const card = conversation.locator(".run-card").filter({
    has: page.locator(`a[href$="/runs/${runId}"]`),
  });
  const head = card.locator(".run-head");
  await expect(head.locator(".live-dot")).toBeVisible();
  await head.click();
  const log = card.getByRole("log", { name: "Run log" });
  await expect(log).toBeVisible();
  const line = (text: string) =>
    `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } })}\n`;
  const tag = testInfo.project.name;
  appendFileSync(live.logPath ?? "", line(`Checking the retry flow (${tag}).`));
  const first = log.locator(".run-log-line").filter({
    hasText: `Checking the retry flow (${tag}).`,
  });
  await expect(first).toBeVisible({ timeout: 15_000 });
  await expect(log.locator(".log-cursor")).toHaveCount(1);
  // Numbered lines, and a new one arrives while the card is open.
  const numbers = await log.locator(".run-log-number").allTextContents();
  expect(numbers[0]).toBe("1");
  appendFileSync(live.logPath ?? "", line(`Retry flow verified (${tag}).`));
  await expect(
    log
      .locator(".run-log-line")
      .filter({ hasText: `Retry flow verified (${tag}).` }),
  ).toBeVisible({ timeout: 15_000 });
  await page.screenshot({
    path: testInfo.outputPath("conversation-live.png"),
    fullPage: true,
  });

  // A message sent now rises in.
  const text = `Please also cover the weekend case (${tag}).`;
  await page.getByLabel("Message the factory").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  const sent = conversation.getByRole("article").filter({ hasText: text });
  await expect(sent).toContainText("You");
  await expect(sent.locator("xpath=..")).toHaveClass(/rise-in/);
  expect(errors).toEqual([]);
});
