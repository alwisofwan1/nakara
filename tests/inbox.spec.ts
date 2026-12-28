import { expect, type Page, test } from "@playwright/test";

const pill = (page: Page, label: string) =>
  page
    .getByRole("group", { name: "Filter by kind" })
    .getByRole("button", { name: new RegExp(`^${label} \\d+$`) });

const row = (page: Page, title: string) =>
  page
    .getByRole("region", { name: "Inbox" })
    .getByRole("link", { name: new RegExp(title.replace(/[()]/g, "\\$&")) });

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const theme of ["light", "dark"] as const) {
  test(`inbox split in the ${theme} theme: groups, filters, the Done fold, selection and the 390px view`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(
      (t) => localStorage.setItem("nakara:theme", t),
      theme,
    );
    await page.goto("./inbox");
    const list = page.getByRole("region", { name: "Inbox" });
    await expect(
      list.getByRole("heading", { name: "Inbox", exact: true }),
    ).toBeVisible();
    await expect(list).toContainText(/\d+ waiting on you/);
    const needs = list.getByRole("list", { name: "Needs you" });
    const rows = needs.getByRole("listitem");

    // Each kind sits in Needs you with its tag and a one-line preview.
    await expect(
      row(page, "Support month and day names in cron"),
    ).toContainText("Spec to approve");
    await expect(
      row(page, "Dashboard card for cost per merged PR"),
    ).toContainText("Ready to merge");
    await expect(
      row(page, "Dashboard card for cost per merged PR"),
    ).toContainText("PR #10 is ready for review and merge.");
    await expect(row(page, "Smoke test work item")).toContainText("Run failed");
    await expect(row(page, "Smoke test work item")).toContainText(
      "review run #6 failed: Smoke test failure",
    );
    await expect(row(page, "Run limit item")).toContainText(
      "Run limit reached",
    );
    await expect(
      needs.getByRole("link", { name: /Smoke test work item/ }),
    ).toContainText("#default");

    // In flight lists moving work with its stage; Done is folded away.
    const flight = list.getByRole("list", { name: "In flight" });
    await expect(
      flight.getByRole("link", {
        name: /Daily digest of open work in Telegram/,
      }),
    ).toContainText("Building");
    const fold = list.getByRole("button", { name: /^Done · \d+$/ });
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    const done = list.getByRole("list", { name: "Done" });
    await expect(done).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath(`inbox-desktop-${theme}.png`),
    });
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(
      done.getByRole("link", { name: /Weekly health check/ }),
    ).toBeVisible();
    const count = Number(/(\d+)$/.exec((await fold.textContent()) ?? "")?.[1]);
    await expect(done.getByRole("listitem")).toHaveCount(count);
    await fold.click();
    await expect(done).toHaveCount(0);

    // Each pill's count matches the Needs you rows it shows. Another project
    // may act on the shared server meanwhile, so the count is re-read until
    // both agree.
    for (const label of ["Specs", "Questions", "Merge", "Paused", "All"]) {
      await pill(page, label).click();
      await expect(pill(page, label)).toHaveAttribute("aria-pressed", "true");
      await expect(async () => {
        const text = (await pill(page, label).textContent()) ?? "";
        const n = Number(/(\d+)$/.exec(text)?.[1]);
        expect(n).toBeGreaterThan(0);
        // All counts the card of proposed rules too.
        const cards = await list
          .getByRole("list", { name: "Proposed rules" })
          .getByRole("listitem")
          .count();
        await expect(rows).toHaveCount(n - cards, { timeout: 500 });
      }).toPass();
    }
    await pill(page, "Paused").click();
    await expect(page).toHaveURL(/kind=failed/);
    await expect(row(page, "Smoke test work item")).toBeVisible();
    await expect(
      needs.getByRole("link", { name: /Dashboard card/ }),
    ).toHaveCount(0);
    // The pills filter Needs you only: In flight stays.
    await expect(flight).toBeVisible();
    await pill(page, "All").click();

    // The first waiting item opened by itself; closed, it stays closed and
    // the right side asks for a row.
    await expect(rows.first().getByRole("link")).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.getByRole("link", { name: "Close thread" }).click();
    await expect(page).not.toHaveURL(/item=/);
    await expect(
      page.getByRole("region", { name: "Pick a Work Item" }),
    ).toBeVisible();

    // A row opens its thread on the right; the URL keeps it across a reload.
    await row(page, "Dashboard card for cost per merged PR").click();
    await expect(page).toHaveURL(/[?&]item=\d+/);
    const id = /[?&]item=(\d+)/.exec(page.url())?.[1];
    const thread = page.getByRole("complementary", {
      name: `Work item #${id}`,
    });
    await expect(
      thread.getByRole("heading", {
        name: "Dashboard card for cost per merged PR",
      }),
    ).toBeVisible();
    await expect(
      row(page, "Dashboard card for cost per merged PR"),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("region", { name: "Pick a Work Item" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath(`inbox-thread-desktop-${theme}.png`),
    });
    await page.reload();
    await expect(
      thread.getByRole("heading", {
        name: "Dashboard card for cost per merged PR",
      }),
    ).toBeVisible();
    await expect(
      row(page, "Dashboard card for cost per merged PR"),
    ).toHaveAttribute("aria-current", "page");
    // An in-flight row opens the same way.
    await flight
      .getByRole("link", { name: /Daily digest of open work in Telegram/ })
      .click();
    await expect(
      page
        .getByRole("complementary", { name: /^Work item #/ })
        .getByRole("heading", {
          name: "Daily digest of open work in Telegram",
        }),
    ).toBeVisible();
    await page
      .getByRole("complementary", { name: /^Work item #/ })
      .getByRole("link", { name: "Close thread" })
      .click();
    await expect(page).not.toHaveURL(/item=/);
    await expect(
      page.getByRole("region", { name: "Pick a Work Item" }),
    ).toBeVisible();

    // 390px: the list or the thread, one at a time, with a way back.
    await page.setViewportSize({ width: 390, height: 844 });
    // Needs you, as a phone lists it (phone-needs-you.spec.ts has the rest).
    const phoneList = page.locator(".phone-tab-page");
    await expect(phoneList).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Pick a Work Item" }),
    ).toBeHidden();
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`inbox-mobile-${theme}.png`),
      fullPage: true,
    });
    await phoneList.getByRole("link", { name: /Smoke test work item/ }).click();
    // The thread in its channel; Back is the list.
    await expect(page).toHaveURL(/\/f\/default\/threads\?item=\d+$/);
    await expect(page.locator(".phone-thread-title")).toHaveText(
      "Smoke test work item",
    );
    await expect(phoneList).toBeHidden();
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`inbox-thread-mobile-${theme}.png`),
    });
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(phoneList).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("acting in the Inbox thread takes the row out of Needs you, without a reload", async ({
  page,
}, testInfo) => {
  // See tests/server.ts: the fixture has items to act on for each project name.
  const project = testInfo.project.name;
  await page.goto("./inbox");
  const needs = page.getByRole("list", { name: "Needs you" });
  const thread = page.getByRole("complementary", { name: /^Work item #/ });
  let loads = 0;
  page.on("load", () => {
    loads++;
  });

  // Request changes needs what should change.
  await row(page, `Cron spec to reject (${project})`).click();
  await expect(thread).toContainText("Spec waits for your approval");
  await thread.getByRole("button", { name: "Request changes" }).click();
  await thread
    .getByLabel("What should change")
    .fill("Also accept lowercase names.");
  await thread.getByRole("button", { name: "Send changes" }).click();
  await expect(
    needs.getByRole("link", {
      name: new RegExp(`Cron spec to reject \\(${project}\\)`),
    }),
  ).toHaveCount(0);

  // Approve a spec.
  await row(page, `Cron spec to approve (${project})`).click();
  await thread.getByRole("button", { name: "Approve spec" }).click();
  await expect(
    needs.getByRole("link", {
      name: new RegExp(`Cron spec to approve \\(${project}\\)`),
    }),
  ).toHaveCount(0);

  // Answer a question with a suggested answer.
  await row(page, `Digest question (${project})`).click();
  await expect(thread).toContainText("Which time should the digest go out");
  await thread
    .getByRole("list", { name: "Suggested answers" })
    .getByRole("button", { name: "17:00 UTC every day" })
    .click();
  await expect(
    needs.getByRole("link", {
      name: new RegExp(`Digest question \\(${project}\\)`),
    }),
  ).toHaveCount(0);
  expect(loads).toBe(0);
});

test("an empty inbox says nothing waits on you", async ({ page }, testInfo) => {
  // The shared fixture always has work waiting, so this page sees an empty inbox.
  await page.route("**/api/inbox", (route) =>
    route.fulfill({
      json: {
        entries: [],
        reach: [],
        budget: [],
        lessons: [],
        logins: [],
        connectors: [],
        rules: [],
        counts: { all: 0, question: 0, spec: 0, pr: 0, failed: 0 },
      },
    }),
  );
  // A fixed copy: proxying live refetches races the end of the test.
  const status = await (await page.request.get("./api/status")).json();
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { ...status, inbox: 0 } }),
  );
  await page.goto("./inbox");
  const needs = page.getByRole("region", { name: "Needs you" });
  await expect(needs).toContainText("Nothing here waits on you.");
  await expect(needs).toContainText(
    "Spec approvals, questions and ready PRs will show up here and on Telegram.",
  );
  await expect(page.getByText("0 waiting on you")).toBeVisible();
  await expect(pill(page, "All")).toHaveText("All 0");
  await expect(
    page.getByRole("link", { name: "Inbox", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("inbox-empty-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("inbox-empty-mobile.png"),
    fullPage: true,
  });
});

test("a proposed lesson is approved with edited lines, or rejected with a reason", async ({
  page,
}) => {
  const lesson = {
    id: 7,
    factory: "default",
    itemId: 1,
    itemTitle: "Lesson item",
    lines: ["Run the tests."],
    mistake: "skipped the tests",
    suggestCheck: true,
    at: "2026-11-25T00:00:00.000Z",
  };
  await page.route("**/api/inbox", (route) =>
    route.fulfill({
      json: {
        entries: [],
        reach: [],
        budget: [],
        lessons: [lesson],
        logins: [],
        connectors: [],
        rules: [],
        counts: { all: 1, question: 0, spec: 0, pr: 0, failed: 0 },
      },
    }),
  );
  const sent: unknown[] = [];
  await page.route("**/api/lessons/7", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("./inbox");
  const card = page.getByRole("region", { name: /Proposed lesson/ });
  await expect(card).toContainText("Mistake: skipped the tests");
  await expect(card).toContainText("A lint rule, type or test");
  await expect(card.getByRole("link", { name: "Lesson item" })).toHaveAttribute(
    "href",
    /\/items\/1$/,
  );
  const lines = card.getByLabel(/Lines for every agent/);
  await expect(lines).toHaveValue("Run the tests.");
  await lines.fill("Run npm test.\n\n  Cite the issue.  ");
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(
    page.locator(".toast").getByText("Lesson approved.", { exact: true }),
  ).toBeVisible();

  await card.getByLabel("Reason to reject").fill("too vague");
  await card.getByRole("button", { name: "Reject" }).click();
  await expect(
    page.locator(".toast").getByText("Lesson rejected.", { exact: true }),
  ).toBeVisible();
  expect(sent).toEqual([
    { decision: "approve", lines: ["Run npm test.", "Cite the issue."] },
    { decision: "reject", reason: "too vague" },
  ]);
});

test("a factory held by its daily budget shows in the Inbox with a link to raise it", async ({
  page,
}, testInfo) => {
  await page.route("**/api/inbox", (route) =>
    route.fulfill({
      json: {
        entries: [],
        reach: [],
        budget: [
          {
            factory: "default",
            spentUsd: 6.25,
            capUsd: 5,
            resetsAt: "2026-12-09T00:00:00.000Z",
          },
        ],
        lessons: [],
        logins: [],
        connectors: [],
        rules: [],
        counts: { all: 1, question: 0, spec: 0, pr: 0, failed: 0 },
      },
    }),
  );
  await page.goto("./inbox");
  const held = page.getByRole("list", { name: "Daily budget" });
  await expect(held).toContainText("Daily budget reached");
  await expect(held).toContainText("Its Runs cost $6.25 today, of $5.00.");
  await expect(held).toContainText("(00:00 UTC)");
  await expect(
    held.getByRole("link", { name: "Raise the daily budget" }),
  ).toHaveAttribute("href", /\/f\/default\/settings#settings-daily-budget$/);
  await page.screenshot({
    path: testInfo.outputPath("inbox-daily-budget.png"),
    fullPage: true,
  });
});

test("a harness that needs a new login shows in the Inbox, and Codex logs in there with a device code", async ({
  page,
}, testInfo) => {
  const failure = {
    runId: 298,
    itemId: 32,
    at: "2026-12-09T04:34:23.074Z",
    error: "Your access token could not be refreshed.",
  };
  let loggedIn = false;
  await page.route("**/api/inbox", (route) =>
    route.fulfill({
      json: {
        entries: [],
        reach: [],
        budget: [],
        lessons: [],
        logins: loggedIn
          ? []
          : [{ harness: "codex", factory: "default", ...failure }],
        connectors: [],
        rules: [],
        counts: {
          all: loggedIn ? 0 : 1,
          question: 0,
          spec: 0,
          pr: 0,
          failed: 0,
        },
      },
    }),
  );
  let login = {
    status: "idle",
    url: null as string | null,
    code: null as string | null,
    startedAt: null,
    endedAt: null,
    error: null,
  };
  const started: string[] = [];
  await page.route("**/api/harness-logins", (route) =>
    route.fulfill({
      json: [
        {
          harness: "codex",
          failure: loggedIn ? null : failure,
          loggedInAt: null,
          login,
        },
        { harness: "claude", failure: null, loggedInAt: null, login: null },
      ],
    }),
  );
  await page.route("**/api/harness-logins/codex", (route) => {
    started.push(route.request().method());
    login = {
      ...login,
      status: "waiting",
      url: "https://auth.openai.com/codex/device",
      code: "RH9N-8GXE2",
    };
    return route.fulfill({ json: login });
  });
  await page.goto("./inbox");
  const card = page.getByRole("list", { name: "Harness logins" });
  await expect(card).toContainText("Codex needs a new login");
  await expect(card.getByRole("link", { name: "Run #298" })).toBeVisible();
  await card.getByRole("button", { name: "Log in to Codex" }).click();
  await expect(card.getByTestId("codex-login-code")).toHaveText("RH9N-8GXE2");
  await expect(
    card.getByRole("link", { name: "https://auth.openai.com/codex/device" }),
  ).toBeVisible();
  expect(started).toEqual(["POST"]);
  await page.screenshot({
    path: testInfo.outputPath("inbox-codex-login.png"),
    fullPage: true,
  });

  // codex finishes: the poll sees it, and the Inbox drops the card without a live event.
  loggedIn = true;
  login = { ...login, status: "succeeded" };
  await expect(card).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("inbox-codex-logged-in.png"),
    fullPage: true,
  });
});
