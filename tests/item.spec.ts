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

test("work item page: progress, conversation, properties and spec approval", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./activity");
  let loads = 0;
  page.on("load", () => loads++);
  await page
    .getByRole("link", { name: "Support month and day names in cron" })
    .click();
  await expect(page).toHaveURL(/\/items\/\d+$/);
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: /Support month and day names in cron/,
    }),
  ).toBeVisible();
  expect(loads).toBe(0);
  await expect(page.getByLabel("Breadcrumb")).toContainText("Activity");

  // Waiting on its spec, the item is at Planning, and needs the Operator.
  const progress = page.getByRole("list", {
    name: "Stage: Planning, step 3 of 7",
  });
  await expect(progress.locator('[aria-current="step"]')).toHaveText(
    "Planning",
  );
  await expect(page.locator(".thread-header .status-pill")).toHaveText(
    "Needs you",
  );

  const conversation = page.getByRole("region", { name: "Conversation" });
  // The item's request opens the conversation, from its requester.
  const request = conversation.getByRole("article").first();
  await expect(request).toContainText("alwisofwan1");
  await expect(request).toContainText("Support JAN–DEC and SUN–SAT");
  await expect(conversation).toContainText("Foreman");
  const triage = conversation
    .getByRole("article")
    .filter({ hasText: "triage · claude opus" });
  await expect(triage).toContainText("parseCron throws on MON");
  await expect(triage).toContainText("Succeeded");
  await expect(triage.getByRole("link", { name: "View log →" })).toBeVisible();

  const card = page.getByRole("region", { name: "Action" });
  await expect(card).toContainText("Spec waits for your approval");
  await expect(card.getByRole("link", { name: "Spec #12" })).toHaveAttribute(
    "href",
    "https://github.com/alwisofwan1/nakara/pull/12",
  );
  await expect(card.getByRole("link", { name: "Read the spec" })).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Approve spec" }),
  ).toBeEnabled();
  await card.getByRole("button", { name: "Request changes" }).click();
  await expect(card.getByLabel("What should change")).toBeVisible();
  await card.getByRole("button", { name: "Back" }).click();

  const properties = page.getByRole("complementary", { name: "Properties" });
  await expect(properties).toContainText("Spec needs approval");
  await expect(properties).toContainText("GitHub issue");
  await expect(
    properties.getByRole("link", { name: "Issue nakara#5" }),
  ).toHaveAttribute("href", "https://github.com/alwisofwan1/nakara/issues/5");
  await expect(
    properties.getByRole("link", { name: "Spec #12" }),
  ).toHaveAttribute("href", "https://github.com/alwisofwan1/nakara/pull/12");
  // $1.12 of the $15.00 budget: the bar is 7.5% full.
  await expect(properties).toContainText("$1.12 of $15.00");
  await expect(properties).toContainText("7%");
  const bar = properties.locator("[data-ratio] > div");
  const [used, track] = await Promise.all([
    bar.evaluate((el) => el.getBoundingClientRect().width),
    bar.evaluate((el) => el.parentElement?.getBoundingClientRect().width ?? 0),
  ]);
  expect(used / track).toBeCloseTo(1.12 / 15, 2);
  await expect(properties.getByRole("listitem")).toHaveCount(2);
  await page.screenshot({
    path: testInfo.outputPath("desktop.png"),
    fullPage: true,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("mobile.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("work item page renders each state's action card", async ({
  page,
}, testInfo) => {
  // Eight states, each with a full-page screenshot.
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  type State = {
    title: string;
    name: string;
    expected: (string | RegExp)[];
    disabled?: string[];
    enabled?: string[];
  };
  const states: State[] = [
    {
      title: "Retry the last agent",
      name: "question",
      expected: [
        "The Foreman asks you",
        "should retry re-run review",
        "Your answer",
      ],
    },
    {
      title: "Verify the retry flow",
      name: "building",
      expected: ["verify · codex", /Running \d/, "Open run"],
      enabled: ["Stop run"],
    },
    {
      title: "Retry failed work items",
      name: "handoff",
      expected: [
        "Handoff: confirm the merge",
        "feat: retry failed work items",
        "PR #14 · acme/widgets · nakara/item-23 → main",
        "CI: checks passing on 9f3c2a1",
        "+184−22",
        "Open PR on GitHub",
        "View diff",
      ],
      enabled: ["Merge PR #14", "Request changes"],
    },
    {
      title: "Budget exhausted item",
      name: "failed",
      expected: ["Paused at its Budget", "$15.00 of $15.00 spent"],
      // No failed run to retry: only the budget blocks this item.
      enabled: ["Raise budget", "Cancel item"],
    },
    {
      title: "Run limit item",
      name: "run-limit",
      expected: ["Paused at its run limit", "50 of 50 runs used"],
      enabled: ["Raise run limit +10", "Cancel item"],
    },
    {
      title: "Smoke test work item",
      name: "run-failed",
      expected: ["Run failed", "last run review failed", "Smoke test failure"],
      enabled: ["Retry", "Raise budget"],
    },
    {
      title: "Weekly health check",
      name: "complete",
      expected: ["Completed", "Cost", "Runs", "Revisions", "1 round · passed"],
    },
    {
      title: "Cancelled item",
      name: "cancelled",
      expected: ["Cancelled", "Cancelling is final", "Duplicate as new work"],
      enabled: ["Duplicate as new work"],
    },
  ];
  // Client-side navigation only: the dev project would rebuild every module on a reload.
  await page.goto("./activity");
  for (const { title, name, expected, disabled = [], enabled = [] } of states) {
    const link = page.getByRole("link", { name: title, exact: true });
    const complete = page.getByRole("button", { name: /^Complete \d+$/ });
    await expect(complete).toBeVisible();
    if ((await complete.getAttribute("aria-expanded")) === "false")
      await complete.click();
    await link.click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
    const card = page.getByRole("region", { name: "Action" });
    for (const text of expected) await expect(card).toContainText(text);
    for (const label of disabled)
      await expect(card.getByRole("button", { name: label })).toBeDisabled();
    for (const label of enabled)
      await expect(card.getByRole("button", { name: label })).toBeEnabled();
    if (name === "cancelled" || name === "complete")
      await expect(page.getByLabel("Message the factory")).toHaveCount(0);
    else await expect(page.getByLabel("Message the factory")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`state-${name}.png`),
      fullPage: true,
    });
    // The run count sits next to the budget in the item's properties.
    if (name === "run-limit")
      await expect(page.getByText("50 of 50", { exact: true })).toBeVisible();
    if (name === "failed" || name === "run-failed" || name === "run-limit") {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(card).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`state-${name}-mobile.png`),
        fullPage: true,
      });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Activity" })
      .click();
  }
  expect(errors).toEqual([]);
});

test("request changes on a handed-off PR and the composer message the foreman", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const project = testInfo.project.name;
  await page.goto(`./items/${await itemId(page, "Retry failed work items")}`);
  let loads = 0;
  page.on("load", () => loads++);
  const card = page.getByRole("region", { name: "Action" });
  await card.getByRole("button", { name: "Request changes" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Request changes on PR #14",
  });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Feedback/).fill(`Rename the flag (${project})`);
  await page.screenshot({ path: testInfo.outputPath("request-changes.png") });
  await dialog.getByRole("button", { name: "Send feedback" }).click();
  await expect(dialog).toBeHidden();
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(
    conversation
      .getByRole("article")
      .filter({ hasText: `Rename the flag (${project})` }),
  ).toContainText("Changes requested on PR #14:");

  const composer = page.getByLabel("Message the factory");
  await composer.fill(`Also update the docs (${project})`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(composer).toHaveValue("");
  await expect(conversation).toContainText(`Also update the docs (${project})`);
  expect(loads).toBe(0);
  expect(errors).toEqual([]);
});

test("a missing work item, run or agent shows Page not found", async ({
  page,
}) => {
  for (const path of [
    "./items/999999",
    "./items/abc",
    "./runs/999999",
    "./runs/abc",
    "./f/default/agents/nobody",
  ]) {
    await page.goto(path);
    await expect(
      page.getByText("Page not found.", { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveTitle("Page not found · Default · Nakara");
  }
});

for (const recovery of ["Try again", "the live stream reconnecting"]) {
  test(`a work item that failed to load comes back with ${recovery}`, async ({
    page,
  }) => {
    const id = await itemId(page, "Retry failed work items");
    const api = /\/api\/items\/\d+$/;
    const events = /\/api\/events$/;
    await page.route(api, (route) =>
      route.fulfill({ status: 500, json: { error: { message: "Down" } } }),
    );
    // The stream reloads failed pages when it connects; keep it down until the API is back.
    await page.route(events, (route) => route.abort());
    await page.goto(`./items/${id}`);
    const failed = page.getByRole("region", {
      name: "This page failed to load",
    });
    // A server error is retried three times (about 7 s) before the page fails.
    await expect(failed).toContainText("Down", { timeout: 15_000 });
    await page.unroute(api);
    if (recovery === "Try again")
      await failed.getByRole("button", { name: "Try again" }).click();
    else await page.unroute(events);
    await expect(
      page.getByRole("heading", { name: /Retry failed work items/ }),
    ).toBeVisible();
  });
}

test("a failed verify shows on the item page, and Re-run verify starts it again", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Retry failed work items");
  let rerunning = false;
  const posted: string[] = [];
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    await route.fulfill({
      response,
      json: {
        ...item,
        verify: {
          status: "failed",
          repo: "acme/app",
          head: "3e15a96",
          failed: "npm test",
          reason: null,
          runId: 1,
          rerunning,
        },
      },
    });
  });
  await page.route(`**/api/items/${id}/reverify`, (route) => {
    posted.push(route.request().method());
    rerunning = true;
    return route.fulfill({ status: 202, json: { started: true } });
  });
  await page.goto(`./items/${id}`);
  const card = page.getByRole("region", { name: "Verify" });
  await expect(card).toContainText("Verify failed: npm test");
  await expect(card).toContainText("acme/app at 3e15a96");
  await expect(page.getByRole("region", { name: "Action" })).toContainText(
    "Nakara verify failed: npm test",
  );
  await card.getByRole("button", { name: "Re-run verify" }).click();
  await expect(
    card.getByRole("button", { name: "Re-running verify…" }),
  ).toBeDisabled();
  expect(posted).toEqual(["POST"]);
  await page.screenshot({ path: testInfo.outputPath("item-reverify.png") });
  // A refetch still in flight at teardown would read a disposed response.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});

test("a passed verify shows on the PR card with its head", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Retry failed work items");
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    await route.fulfill({
      response,
      json: {
        ...item,
        verify: {
          status: "passed",
          repo: "acme/widgets",
          head: "1a2b3c4",
          failed: null,
          reason: null,
          runId: 1,
          rerunning: false,
        },
      },
    });
  });
  await page.goto(`./items/${id}`);
  const card = page.getByRole("region", { name: "Action" });
  await expect(card).toContainText("Handoff: confirm the merge");
  // The verify ran on another head than the PR's current one; each line names its own.
  await expect(card).toContainText("Nakara verify passed on 1a2b3c4");
  await expect(card).toContainText("checks passing on 9f3c2a1");
  await expect(card).not.toContainText("Nakara verify passed on 9f3c2a1");
  // Only a failed or errored verify gets its own card.
  await expect(page.getByRole("region", { name: "Verify" })).toHaveCount(0);
  // A refetch still in flight at teardown would read a disposed response.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});

test("Merge confirms the commit the page shows, and a changed pull request says to look again", async ({
  page,
}, testInfo) => {
  const id = await itemId(page, "Retry failed work items");
  const sent: unknown[] = [];
  const changed = "The pull request changed after you opened it.";
  let github: Record<string, unknown> = {};
  await page.route(`**/api/items/${id}/pr`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), ...github },
    });
  });
  await page.route(`**/api/items/${id}/merge`, (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({
      status: 409,
      json: { error: { code: "policy", message: changed } },
    });
  });
  await page.goto(`./items/${id}`);
  await page.getByRole("button", { name: "Merge PR #14" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("This confirms commit 9f3c2a1.");
  await dialog.getByRole("button", { name: "Merge PR #14" }).click();
  await expect(dialog).toContainText(changed);
  const headSha = "9f3c2a1d4e5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d";
  expect(sent).toEqual([{ headSha, admin: false }]);
  // GitHub asks for an approval: the project's rules hold unless Settings say otherwise.
  const card = page.getByRole("region", { name: "Action" });
  github = { review: "approval", adminMerge: false };
  await page.reload();
  await expect(card.getByRole("note")).toContainText(
    "approve the pull request there first",
  );
  await expect(card.getByRole("button", { name: /admin rights/ })).toHaveCount(
    0,
  );
  github = { review: "approval", adminMerge: true };
  await page.reload();
  await card
    .getByRole("button", { name: "Merge PR #14 with admin rights" })
    .click();
  await expect(dialog).toContainText("CI must still pass");
  if (testInfo.project.name === "root")
    await page.screenshot({ path: testInfo.outputPath("merge.png") });
  await dialog
    .getByRole("button", { name: "Merge PR #14 with admin rights" })
    .click();
  await expect(dialog).toContainText(changed);
  expect(sent.at(-1)).toEqual({ headSha, admin: true });
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("Add review shows once the PR has used every review, and raises the limit", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Retry failed work items");
  const posted: string[] = [];
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    await route.fulfill({
      response,
      json: {
        ...item,
        closed: false,
        details: {
          ...item.details,
          pr: {
            url: "https://github.com/acme/app/pull/7",
            label: "PR #7",
            merged: false,
          },
        },
        counters: { ...item.counters, reviews: { used: 2, max: 2 } },
      },
    });
  });
  await page.route(`**/api/items/${id}/raise-review-limit`, (route) => {
    posted.push(route.request().method());
    return route.fulfill({ json: { item: { id, maxReviews: 3 } } });
  });
  await page.goto(`./items/${id}`);
  const properties = page.getByRole("complementary", { name: "Properties" });
  await expect(properties).toContainText("2 of 2");
  await properties.getByRole("button", { name: "Add review" }).click();
  await expect.poll(() => posted).toEqual(["POST"]);
  // A refetch still in flight at teardown would read a disposed response.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});

test("Best-of-N attempts (#23): each attempt's status, verify, size and cost, and Pick this one while picking is open", async ({
  page,
}, testInfo) => {
  const id = await itemId(page, "Pick between attempts");
  await page.goto(`./items/${id}`);
  const card = page.getByRole("region", { name: "Attempts" });
  await expect(card).toBeVisible();
  const rows = card.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Pushed");
  await expect(rows.nth(0)).toContainText("verify passed");
  await expect(rows.nth(0)).toContainText("3 files changed");
  await expect(rows.nth(0)).toContainText("$0.40");
  await expect(rows.nth(1)).toContainText("verify failed");
  await expect(rows.nth(2)).toContainText("Out");
  await expect(rows.nth(2)).toContainText("pushed no branch");
  await expect(card.getByRole("button", { name: "Pick this one" })).toHaveCount(
    2,
  );
  expect(await noOverflow(page)).toBe(true);
  if (testInfo.project.name === "root")
    await card.screenshot({ path: testInfo.outputPath("attempts.png") });
});

test("Raise budget: a chosen amount, with a review when none is left, and the cost by agent", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Retry failed work items");
  const posted: unknown[] = [];
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    await route.fulfill({
      response,
      json: {
        ...item,
        budget: {
          usedUsd: 13,
          limitUsd: 15,
          ratio: 13 / 15,
          exhausted: false,
          low: true,
        },
        counters: { ...item.counters, reviews: { used: 2, max: 2 } },
        agentCosts: [
          { agent: "implement", runs: 2, costUsd: 9.5 },
          { agent: "foreman", runs: 6, costUsd: 3.5 },
        ],
      },
    });
  });
  await page.route(`**/api/items/${id}/raise-budget`, (route) => {
    posted.push(route.request().postDataJSON());
    return route.fulfill({ json: { item: { id, budgetUsd: 40 } } });
  });
  await page.goto(`./items/${id}`);
  const properties = page.getByRole("complementary", { name: "Properties" });
  await expect(properties).toContainText("Close to its limit");
  const costs = properties.getByRole("region", { name: "Cost by agent" });
  await expect(costs).toContainText(/implement\s*2 runs · \$9\.50/);
  await expect(costs).toContainText(/foreman\s*6 runs · \$3\.50/);

  await properties.getByRole("button", { name: "Raise budget" }).click();
  const dialog = page.getByRole("dialog", { name: /^Raise the budget of/ });
  await expect(dialog).toContainText("New budget: $40.00");
  await expect(dialog).not.toContainText("keeps its old limit");
  await expect(
    dialog.getByRole("checkbox", { name: /Add a review too/ }),
  ).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("raise-budget.png") });
  await dialog.getByRole("button", { name: "Raise by $25.00" }).click();
  await expect(dialog).toBeHidden();

  // Any other amount, without the review, on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await properties.getByRole("button", { name: "Raise budget" }).click();
  await dialog.getByRole("radio", { name: "Other" }).check();
  await expect(dialog.getByRole("button", { name: "Raise" })).toBeDisabled();
  await dialog.getByLabel(/Amount in USD/).fill("12.5");
  await dialog.getByRole("checkbox", { name: /Add a review too/ }).uncheck();
  await page.screenshot({
    path: testInfo.outputPath("raise-budget-mobile.png"),
  });
  await dialog.getByRole("button", { name: "Raise by $12.50" }).click();
  await expect
    .poll(() => posted)
    .toEqual([
      { amountUsd: 25, addReview: true },
      { amountUsd: 12.5, addReview: false },
    ]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(errors).toEqual([]);
});

test("Raise budget says that a run in progress keeps its old limit", async ({
  page,
}) => {
  const id = await itemId(page, "Retry failed work items");
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    const run = {
      id: 9999,
      name: "implement",
      model: "opus",
      turns: null,
      status: "running",
      startedAt: new Date().toISOString(),
      durationMs: null,
      costUsd: 0,
    };
    await route.fulfill({ response, json: { ...item, runs: [run] } });
  });
  await page.goto(`./items/${id}`);
  await page
    .getByRole("complementary", { name: "Properties" })
    .getByRole("button", { name: "Raise budget" })
    .click();
  await expect(
    page.getByRole("dialog", { name: /^Raise the budget of/ }),
  ).toContainText(
    "The current run keeps its old limit. The next run uses the new budget.",
  );
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
