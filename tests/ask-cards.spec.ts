import { expect, type Page, test } from "@playwright/test";

/** A fixture item's id, by its title. */
async function itemId(page: Page, title: string) {
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: { id: number; title: string }[] };
  const item = items.find((i) => i.title === title);
  if (!item) throw new Error(`No fixture item "${title}"`);
  return item.id;
}

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

const ASKS = [
  {
    title: "Support month and day names in cron",
    label: "Spec waits for your approval",
    buttons: ["Approve spec", "Request changes"],
  },
  {
    title: "Retry the last agent",
    label: "The Foreman asks you",
    buttons: [],
  },
  {
    title: "Retry failed work items",
    label: "Handoff: confirm the merge",
    buttons: ["Merge PR #14", "Request changes"],
  },
  {
    title: "Budget exhausted item",
    label: "Paused at its Budget",
    buttons: ["Raise budget", "Cancel item"],
  },
  {
    title: "Run limit item",
    label: "Paused at its run limit",
    buttons: ["Raise run limit +10", "Cancel item"],
  },
];

test("each ask shows as an ask card in the conversation, at desktop and 390px, in both themes", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const ids = new Map<string, number>();
  for (const { title } of ASKS) ids.set(title, await itemId(page, title));
  for (const theme of ["light", "dark"]) {
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const { title, label, buttons } of ASKS) {
        await page.goto(`./items/${ids.get(title)}`);
        const conversation = page.getByRole("region", {
          name: "Conversation",
        });
        // The ask sits in the conversation, as its one action card; on a phone
        // in the composer.
        const card = (width === 390 ? page : conversation).getByRole("region", {
          name: "Action",
        });
        await expect(card).toHaveCount(1);
        await expect(card.getByRole("heading", { name: label })).toBeVisible();
        for (const name of buttons)
          await expect(card.getByRole("button", { name })).toBeEnabled();
        // Aligned with the messages' text on desktop, full width on a phone.
        const [cardX, textX] = await Promise.all([
          card.evaluate((el) => el.getBoundingClientRect().left),
          conversation
            .locator(".message-body")
            .first()
            .evaluate((el) => el.getBoundingClientRect().left),
        ]);
        if (width === 1440) expect(Math.abs(cardX - textX)).toBeLessThan(2);
        expect(await noOverflow(page)).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(
            `ask-${label.split(":")[0]?.replaceAll(" ", "-")}-${theme}-${width}.png`,
          ),
          fullPage: true,
        });
      }
    }
  }
  expect(errors).toEqual([]);
});

test("a suggested answer answers the question, and the ask collapses to a resolved line", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Retry the last agent");
  // The fixture's question has no options; serve two, then the answered state.
  let answered: string | null = null;
  let posted: unknown = null;
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    if (item.card.kind !== "question" && !answered)
      return route.fulfill({ response });
    const json = answered
      ? {
          ...item,
          card: { kind: "none" },
          needsYou: { kind: "none", label: null },
          conversation: [
            ...item.conversation,
            {
              kind: "approval",
              id: item.card.approvalId ?? 999,
              approval: "question",
              status: "answered",
              refUrl: null,
              refLabel: null,
              answer: answered,
              at: new Date().toISOString(),
            },
          ],
        }
      : {
          ...item,
          card: {
            ...item.card,
            options: ["Re-run review", "Back to implement"],
          },
        };
    await route.fulfill({ response, json });
  });
  await page.route("**/api/approvals/*", async (route) => {
    posted = route.request().postDataJSON();
    answered = "Re-run review";
    await route.fulfill({ json: { ok: true } });
  });
  for (const width of [1440, 390]) {
    answered = null;
    posted = undefined;
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`./items/${id}`);
    const conversation = page.getByRole("region", { name: "Conversation" });
    // On a phone the ask is in the composer.
    const phone = width === 390;
    const card = (phone ? page : conversation).getByRole("region", {
      name: "Action",
    });
    const options = card.getByRole("list", { name: "Suggested answers" });
    await expect(options.getByRole("button")).toHaveText([
      "Re-run review",
      "Back to implement",
    ]);
    // An answer of the Operator's own goes in the card, and the composer stays
    // for messages; a phone has one field, which takes the answer.
    await expect(
      (phone ? page : card).getByRole("button", { name: "Send answer" }),
    ).toBeDisabled();
    await expect(
      phone
        ? page.getByPlaceholder("Or write your own answer")
        : card.getByLabel("Or write your own answer"),
    ).toBeVisible();
    await expect(page.getByLabel("Message the factory")).toHaveCount(
      phone ? 0 : 1,
    );
    await options.getByRole("button", { name: "Re-run review" }).click();
    // On a phone it can be undone first (phone-needs-you.spec.ts).
    await expect
      .poll(() => posted, { timeout: phone ? 10_000 : 5000 })
      .toEqual({ decision: "answer", answer: "Re-run review" });
    await expect(card).toHaveCount(0);
    const resolved = conversation.locator(".resolved-line").last();
    await expect(resolved).toContainText("Answered: “Re-run review”");
    await expect(resolved.locator("time")).toBeVisible();
    await expect(page.getByLabel("Message the factory")).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`resolved-question-${width}.png`),
      fullPage: true,
    });
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});

test("past asks stay as resolved lines: spec decisions, merges and raised limits", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Weekly health check");
  const at = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    await route.fulfill({
      response,
      json: {
        ...item,
        conversation: [
          ...item.conversation,
          {
            kind: "approval",
            id: 901,
            approval: "spec",
            status: "rejected",
            refUrl: "https://github.com/acme/widgets/pull/12",
            refLabel: "#12",
            answer: "Cover weekends",
            at: at(9),
          },
          {
            kind: "approval",
            id: 902,
            approval: "spec",
            status: "approved",
            refUrl: "https://github.com/acme/widgets/pull/12",
            refLabel: "#12",
            answer: null,
            at: at(8),
          },
          { kind: "resolved", id: 903, ask: "budget", limitUsd: 25, at: at(7) },
          {
            kind: "resolved",
            id: 904,
            ask: "run-limit",
            maxRuns: 60,
            at: at(6),
          },
          {
            kind: "resolved",
            id: 905,
            ask: "handoff",
            prUrl: "https://github.com/acme/widgets/pull/14",
            prLabel: "PR #14",
            at: at(5),
          },
        ],
      },
    });
  });
  for (const theme of ["light", "dark"]) {
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`./items/${id}`);
      const lines = page
        .getByRole("region", { name: "Conversation" })
        .locator(".resolved-line");
      await expect(lines).toContainText([
        "Requested changes to Spec #12",
        "Approved Spec #12",
        "Raised the budget to $25.00",
        "Raised the run limit to 60 runs",
        "Merged PR #14",
      ]);
      await expect(
        lines.getByRole("link", { name: "Merged PR #14" }),
      ).toHaveAttribute("href", "https://github.com/acme/widgets/pull/14");
      expect(await noOverflow(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`resolved-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});

test("a question the Foreman just asked is formatted, and said once", async ({
  page,
}, testInfo) => {
  const id = await itemId(page, "Retry the last agent");
  const question =
    "Blocked by https://github.com/acme/widgets/pull/266.\n\n1. Open **Settings**\n2. Check `GH_TOKEN`\n\n```sh\ngh auth status\n```\n\nGo on?";
  let later = false;
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    const say = (entry: number, author: string, body: string) => ({
      kind: "message",
      id: entry,
      author,
      name: author === "factory" ? "Foreman" : "You",
      via: null,
      routed: null,
      body,
      at: new Date().toISOString(),
    });
    await route.fulfill({
      response,
      json: {
        ...item,
        card: { ...item.card, prompt: question, options: ["Go on", "Stop"] },
        conversation: [
          ...item.conversation,
          say(901, "factory", question),
          ...(later ? [say(902, "human", "One moment")] : []),
        ],
      },
    });
  });
  for (const width of [1440, 390]) {
    later = false;
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`./items/${id}`);
    const conversation = page.getByRole("region", { name: "Conversation" });
    // On a phone the ask is in the composer.
    const phone = width === 390;
    const card = (phone ? page : conversation).getByRole("region", {
      name: "Action",
    });
    const message = conversation.locator(".message").last();
    await expect(message.locator("ol > li")).toHaveCount(2);
    await expect(message.locator("strong")).toHaveText("Settings");
    await expect(
      message.getByRole("link", { name: "widgets#266" }),
    ).toHaveAttribute("href", "https://github.com/acme/widgets/pull/266");
    await expect(message.getByRole("button", { name: "Copy" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Go on" })).toBeVisible();
    await expect(card.locator(".markdown")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`question-said-once-${width}.png`),
      fullPage: true,
    });
    // Once something else is said after it, the card says it in full again.
    later = true;
    await page.reload();
    await expect(card.locator(".markdown strong")).toHaveText("Settings");
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
