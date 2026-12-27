import { expect, type Page, test } from "./base-path.ts";
import { loadHistory, toFoot } from "./feed.ts";

/** The top bar's health pill, opened: GitHub, live, Telegram, slots, backup. */
async function systemStatus(page: Page) {
  const panel = page.getByRole("region", { name: "System status" });
  if (!(await panel.isVisible())) await page.locator(".health-pill").click();
  return panel;
}

test("a stale backup is flagged in the health pill and the shell", async ({
  page,
}, testInfo) => {
  const status = await (await page.request.get("./api/status")).json();
  const at = new Date(Date.now() - 3 * 86_400_000).toISOString();
  await page.route("**/api/status", (route) =>
    route.fulfill({ json: { ...status, backup: { at, intervalHours: 24 } } }),
  );
  await page.goto("./activity");
  await expect(page.locator(".health-pill")).toHaveText("Backup stale");
  await expect(await systemStatus(page)).toContainText(
    "Backup · 3d ago · Stale",
  );
  // Lighthouse's banner (a broken fixture factory) is covered by factories.spec.ts.
  await expect(
    page.getByRole("alert").filter({ hasNotText: "Lighthouse" }),
  ).toHaveText(
    "The last backup is from 3d ago, older than twice the 24 h interval. See the server log.",
  );
  await page.screenshot({
    path: testInfo.outputPath("stale-backup.png"),
    fullPage: true,
  });
});

test("Activity shows what closed work came to, and nothing before a PR closes", async ({
  page,
}, testInfo) => {
  const live = await (await page.request.get("./api/f/default/items")).json();
  let outcomes = {
    prs: 62,
    merged: 61,
    closedUnmerged: 1,
    revisionsPerItem: 1.03,
    costPerMergedPrUsd: 10.762,
    medianCycleHours: 1.73,
  };
  await page.route("**/api/f/default/items", (route) =>
    route.fulfill({ json: { ...live, outcomes } }),
  );
  await page.goto("./activity");
  const strip = page.getByRole("region", { name: "Outcomes" });
  const tiles: [string, string, string][] = [
    ["Merge rate", "98%", "61 of 62 PRs"],
    ["Closed unmerged", "1", "PRs closed without a merge"],
    ["Revisions per item", "1.0", "after review"],
    ["Cost per merged PR", "$10.76", "all closed work ÷ merged"],
    ["Median cycle time", "1.7 h", "request → merge"],
  ];
  for (const [label, value, note] of tiles)
    await expect(
      strip.locator("dl > div").filter({ hasText: label }),
    ).toHaveText(
      new RegExp(`${label}\\s*${value.replace("$", "\\$")}\\s*${note}`),
    );
  await page.screenshot({
    path: testInfo.outputPath("outcomes.png"),
    fullPage: true,
  });

  outcomes = {
    prs: 0,
    merged: 0,
    closedUnmerged: 0,
    revisionsPerItem: null,
    costPerMergedPrUsd: null,
    medianCycleHours: null,
  } as unknown as typeof outcomes;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  await expect(strip).toBeHidden();
});

test("Activity shows each scorer's judgments of sampled reports", async ({
  page,
}, testInfo) => {
  const live = await (await page.request.get("./api/f/default/items")).json();
  await page.route("**/api/f/default/items", (route) =>
    route.fulfill({
      json: {
        ...live,
        scores: [
          {
            scorer: "implement-proof",
            sampled: 9,
            scored: 7,
            failed: 1,
            passed: 5,
            passRate: 5 / 7,
            meanScore: 0.785,
          },
        ],
      },
    }),
  );
  await page.goto("./activity");
  const scores = page.getByRole("region", { name: "Scores" });
  await expect(scores).toContainText("Qualityimplement-proof");
  await expect(scores).toContainText("9 sampled, 1 judging");
  const strip = scores.getByLabel("Scorer implement-proof");
  for (const [label, value, note] of [
    ["Pass rate", "71%", "5 of 7 judged"],
    ["Mean score", "0.79", "0 to 1"],
    ["Not judged", "1", "score runs without a label"],
  ])
    await expect(strip.locator("div").filter({ hasText: label })).toHaveText(
      new RegExp(`${label}\\s*${value}\\s*${note}`),
    );
  await expect(page.getByRole("region", { name: "Scores" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("scores.png"),
    fullPage: true,
  });
});

test("a page that fails to render shows its error inside the shell", async ({
  page,
}) => {
  // A malformed run makes the run page throw while rendering.
  await page.route(/\/api\/runs\/\d+$/, (route) => route.fulfill({ json: {} }));
  await page.goto("./runs/1");
  await expect(
    page.getByRole("region", { name: "This page failed to load" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /^Inbox/ })).toBeVisible();
  await expect(page).toHaveTitle("Error · Default · Nakara");
});

test("shell, live status, legacy navigation and mobile menu @proxy @dev", async ({
  page,
}, testInfo) => {
  // One long walk through the shell; on the vite dev server it takes ~30s.
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The server's Content-Security-Policy reports blocked resources only here.
  page.on("console", (message) => {
    if (/Content.Security.Policy/i.test(message.text()))
      errors.push(message.text());
  });
  const events = page.waitForResponse((response) =>
    response.url().endsWith("/api/events"),
  );
  await page.goto("./");
  // Factory pages live under /f/<slug>/; the fixture's only factory is "default".
  await expect(page).toHaveURL(/\/f\/default\/activity$/);
  await expect(
    page.getByRole("heading", { name: "Activity", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Activity · Default · Nakara");
  const status = await systemStatus(page);
  await expect(status).toContainText("Slots · 1/2 busy");
  expect((await events).headers()["content-type"]).toContain(
    "text/event-stream",
  );
  // The fixture snapshots the database at startup; the suite runs for minutes.
  await expect(status).toContainText(
    /Backup · (just now|\d+m ago)(?! · Stale)/,
  );
  await expect(
    page.getByRole("alert").filter({ hasNotText: "Lighthouse" }),
  ).toHaveCount(0);
  const time = status
    .getByRole("listitem")
    .filter({ hasText: "GitHub poll" })
    .locator("time");
  await expect(time).toHaveAttribute("datetime", /T/);
  const firstPoll = await time.getAttribute("datetime");
  // A changed timestamp in this document proves query invalidation, not a reload.
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  await expect(time).not.toHaveAttribute("datetime", firstPoll ?? "", {
    timeout: 5000,
  });
  expect(navigations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("desktop.png"),
    fullPage: true,
  });
  await activity(page);
  // Gone after a full page load: the links below must navigate in place.
  await page.evaluate(() => {
    (window as { inPlace?: boolean }).inPlace = true;
  });
  await page.getByRole("link", { name: /^Inbox/ }).click();
  await expect(
    page.getByRole("heading", { name: "Inbox", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("list", { name: "Needs you" })
    .getByRole("link", { name: /Smoke test work item/ })
    .click();
  await page
    .getByRole("complementary", { name: /^Work item #/ })
    .getByRole("link", { name: "Open as a page" })
    .click();
  await expect(
    page.getByRole("heading", { name: /Smoke test work item/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: /implement.*succeeded/ }).click();
  await expect(
    page.getByRole("heading", { name: "implement · claude" }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: /Smoke test work item/ })
    .click();
  await expect(
    page.getByRole("heading", { name: /Smoke test work item/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => (window as { inPlace?: boolean }).inPlace),
  ).toBe(true);
  // Old factory page links open the first factory's page.
  await page.goto("./definition");
  await expect(page).toHaveURL(/\/f\/default\/definition$/);
  await expect(
    page.getByRole("heading", { name: "Factory definition", exact: true }),
  ).toBeVisible();
  await page.goto("./agents/review");
  await expect(page).toHaveURL(/\/f\/default\/agents\/review$/);
  await expect(
    page.getByRole("heading", { name: "review", exact: true }),
  ).toBeVisible();
  // A factory page's header is its channel; the Agents tab stays selected.
  await expect(
    page
      .getByRole("tablist", { name: "Factory pages" })
      .getByRole("tab", { name: /^Agents/ }),
  ).toHaveAttribute("aria-selected", "true");
  await page.screenshot({
    path: testInfo.outputPath("legacy-agent-link.png"),
    fullPage: true,
  });
  await page.goto("./future/deep");
  await expect(
    page.getByText("Page not found.", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Page not found · Default · Nakara");
  await expect(await systemStatus(page)).toContainText("Slots · 1/2 busy");
  await page.keyboard.press("Escape");
  await expect(page.locator(".desktop-sidebar")).toHaveCSS("width", "256px");
  await page.goto("./");
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "Open navigation menu" });
  await expect(trigger).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("mobile.png"),
    fullPage: true,
  });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Navigation" });
  await expect(dialog).toBeVisible();
  // Status lives in the top bar now, not in the drawer.
  await expect(dialog.locator("footer")).toHaveCount(0);
  await expect(
    dialog.getByRole("navigation", { name: "Factories" }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("mobile-menu.png"),
    fullPage: true,
  });
  await dialog.getByRole("link", { name: "default", exact: true }).click();
  await expect(dialog).toBeHidden();
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});

async function activity(page: Page) {
  const group = (name: string) => page.getByRole("region", { name });
  const header = (name: string) =>
    page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
  for (const name of ["Triage", "Planning", "Building"])
    await expect(header(name)).toHaveAttribute("aria-expanded", "true");
  await expect(header("Complete")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Weekly health check")).toBeHidden();
  await header("Complete").click();
  await expect(group("Complete")).toContainText("Weekly health check");
  await expect(group("Complete")).toContainText("weekly-health-check");
  await header("Planning").click();
  await expect(header("Planning")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Support month and day names")).toBeHidden();
  await header("Planning").click();
  const spec = page.getByRole("main").getByRole("listitem").filter({
    hasText: "Support month and day names in cron",
  });
  await expect(spec).toContainText("Spec needs approval");
  await expect(spec).toContainText("Spec #12");
  await expect(spec).toContainText("nakara#5");
  await expect(spec).toContainText("$1.12");
  const smoke = page
    .getByRole("main")
    .getByRole("listitem")
    .filter({ hasText: "Smoke test work item" });
  await expect(smoke).toContainText("Manual");
  await expect(smoke).not.toContainText("Spec needs approval");

  const source = page.getByRole("radiogroup", { name: "Source" });
  await expect(source.getByRole("radio", { name: "All" })).toBeChecked();
  await source.getByRole("radio", { name: "Telegram" }).check();
  await expect(page).toHaveURL(/source=telegram/);
  await expect(page.getByRole("main").getByRole("listitem")).toHaveCount(1);
  await expect(group("Building")).toContainText("Daily digest");
  await source.getByRole("radio", { name: "All" }).check();
  await expect(page).not.toHaveURL(/source=/);
  // Other specs add items to the shared fixture, so rows are found by content.
  await expect(smoke).toBeVisible();
  await expect(group("Building")).toContainText("Daily digest");

  const hide = page.getByRole("button", { name: "Hide complete" });
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(header("Complete")).toBeHidden();
  await expect(page.getByText("Weekly health check")).toBeHidden();
  await expect(spec).toBeVisible();
  await hide.click();
  await expect(header("Complete")).toBeVisible();
}

test("automations table, details, work item links and mobile layout", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./automations");
  await expect(
    page.getByRole("heading", { name: "Automations", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(11);
  await expect(
    page.getByText("github · issue labeled", { exact: true }),
  ).toBeVisible();
  // The daily digest (#146) ships disabled.
  await expect(
    page.getByRole("switch", { name: "Daily digest enabled" }),
  ).not.toBeChecked();
  await expect(
    page.getByText("github · workflow run completed", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("switch", { name: "CI red on the default branch enabled" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("switch", { name: "Slack request enabled" }),
  ).not.toBeChecked();
  await expect(
    page.getByText("telegram · message", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("cron · 0 2 * * 1", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: "Weekly health check" }),
  ).toContainText("UTC");
  await expect(
    page.getByRole("switch", { name: "Weekly health check enabled" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("switch", { name: "issue-labeled enabled" }),
  ).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath("automations-desktop.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "issue-labeled", exact: true })
    .click();
  const pane = page.getByRole("dialog");
  await expect(
    pane.getByRole("heading", {
      name: "Instructions (automation.md)",
      exact: true,
    }),
  ).toBeVisible();
  // The trigger polls the factory's own label when the file names none.
  await expect(
    pane.getByRole("button", { name: "GitHub label", pressed: true }),
  ).toBeVisible();
  await expect(pane.getByRole("textbox", { name: /^Label/ })).toHaveValue(
    "factory:Nakara",
  );
  await expect(pane).toContainText("Settings");
  await page.screenshot({
    path: testInfo.outputPath("automations-desktop-pane.png"),
    fullPage: true,
  });
  await pane.getByRole("link", { name: /Smoke test work item/ }).click();
  await expect(
    page.getByRole("heading", { name: /Smoke test work item/ }),
  ).toBeVisible();
  await page.goto("./automations");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "issue-labeled", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("automations-390.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "issue-labeled", exact: true })
    .click();
  await expect(pane).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("automations-390-pane.png"),
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(pane).toBeHidden();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test("agents tree and detail tabs", async ({ page }, testInfo) => {
  await page.goto("./agents");
  await expect(
    page.getByRole("heading", { name: "Agents", exact: true }),
  ).toBeVisible();
  const cards = page.locator(".agent-card");
  await expect(cards.first()).toContainText("foreman");
  // The definition spec creates and deletes an agent on the same server, so the
  // shipped agents are checked by name rather than by count.
  for (const name of ["implement", "review", "spec", "triage"])
    await expect(
      page.locator(".agent-child .agent-name > strong", { hasText: name }),
    ).toHaveText(name);
  await expect(page.getByRole("link", { name: "+ New agent" })).toHaveAttribute(
    "href",
    /\/agents\/new$/,
  );
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: testInfo.outputPath(`agents-${width}.png`),
      fullPage: true,
    });
  }
  // On a phone the Foreman is the page head (#44).
  await page
    .getByRole("main")
    .getByRole("link", { name: /Foreman/i })
    .click();
  await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveValue(
    /^# Foreman/,
  );
  await page
    .getByRole("main")
    .getByRole("tab", { name: "Automations", exact: true })
    .click();
  await expect(page.getByRole("tabpanel")).toContainText("issue-labeled");
  await page.screenshot({
    path: testInfo.outputPath("automations-390.png"),
    fullPage: true,
  });
  await page
    .getByRole("main")
    .getByRole("tab", { name: "Settings", exact: true })
    .click();
  const runner = page.getByRole("combobox", { name: "Runner" });
  await expect(runner).toHaveValue("");
  await expect(runner.locator("option:checked")).toHaveText("Default (docker)");
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: testInfo.outputPath(`settings-${width}.png`),
      fullPage: true,
    });
  }
  await page.goto("./agents/implement");
  await page
    .getByRole("main")
    .getByRole("tab", { name: "Runs", exact: true })
    .click();
  await expect(page.getByRole("tabpanel")).toContainText("Run #1");
  await expect(page.getByRole("tabpanel")).toContainText("succeeded");
  await page.screenshot({
    path: testInfo.outputPath("runs-desktop.png"),
    fullPage: true,
  });
  await page
    .getByRole("main")
    .getByRole("tab", { name: "Automations", exact: true })
    .click();
  await expect(page.getByRole("tabpanel")).toContainText(
    "No automations use this agent.",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("runs page filters, live duration and row links", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("./");
  await page.getByRole("link", { name: "Runs", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Runs", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Runs", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Breadcrumb")).toContainText("Runs");
  // Other specs add runs to the shared fixture, so rows are found by content.
  const rows = page.locator("main li");
  const liveRow = rows.filter({ hasText: "Live run item" });
  const reviewRow = rows
    .filter({ hasText: "Smoke test work item" })
    .filter({ hasText: "review run #" });
  const smokeRow = rows
    .filter({ hasText: "Smoke test work item" })
    .filter({ hasText: "implement run #" });
  await expect(liveRow).toHaveCount(1);
  await expect(liveRow).toContainText("foreman run #");
  await expect(liveRow.getByText("Running", { exact: true })).toBeAttached();
  await expect(reviewRow).toHaveCount(1);
  await expect(reviewRow.locator(".run-cell-duration")).toHaveText(
    "Duration 1m 5s",
  );
  await expect(reviewRow.locator(".run-cell-factory")).not.toBeEmpty();

  // The running row's duration counts up in place, without a reload.
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  const duration = liveRow.locator(".run-cell-duration time");
  const before = await duration.getAttribute("datetime");
  await expect(duration).not.toHaveAttribute("datetime", before ?? "", {
    timeout: 5000,
  });
  expect(navigations).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("runs-desktop.png"),
    fullPage: true,
  });

  const status = page.getByRole("navigation", { name: "Filter by status" });
  await status.getByRole("link", { name: "Running", exact: true }).click();
  await expect(page).toHaveURL(/status=running/);
  await expect(liveRow).toHaveCount(1);
  await expect(reviewRow).toHaveCount(0);
  await expect(smokeRow).toHaveCount(0);
  await page.getByLabel("Agent").selectOption("implement");
  await expect(page).toHaveURL(
    /status=running.*agent=implement|agent=implement.*status=running/,
  );
  await expect(page.getByText("No runs match these filters.")).toBeVisible();
  await status.getByRole("link", { name: "Succeeded", exact: true }).click();
  await expect(smokeRow).toHaveCount(1);
  await expect(liveRow).toHaveCount(0);
  await expect(page.getByLabel("Agent")).toHaveValue("implement");
  await status.getByRole("link", { name: "All", exact: true }).click();
  await expect(smokeRow).toHaveCount(1);
  await expect(reviewRow).toHaveCount(0);
  await page.getByLabel("Agent").selectOption("");
  await expect(reviewRow).toHaveCount(1);
  await expect(liveRow).toHaveCount(1);

  await smokeRow.getByRole("link", { name: /Smoke test work item/ }).click();
  await expect(
    page.getByRole("heading", { name: /Smoke test work item/ }),
  ).toBeVisible();
  await page.goBack();
  await smokeRow.getByRole("link", { name: /implement run #/ }).click();
  await expect(
    page.getByRole("heading", { name: /^implement · / }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./runs");
  await expect(liveRow).toHaveCount(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("runs-mobile.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("app shell: rail badges, current page, New work and the theme switch", async ({
  page,
}, testInfo) => {
  const status = await (await page.request.get("./api/status")).json();
  const setup = await (await page.request.get("./api/setup")).json();
  const live = await (
    await page.request.get("./api/runs?status=running")
  ).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./inbox");
  const rail = page.getByRole("navigation", { name: "Main" });
  const inbox = rail.getByRole("link", { name: "Inbox", exact: true });
  const runs = rail.getByRole("link", { name: "Runs", exact: true });
  // Setup moved off the rail: the health pill names failing checks.
  await expect(rail.getByRole("link", { name: "Setup" })).toHaveCount(0);
  // Counts are the links' descriptions, from the data the pages show.
  await expect(inbox).toHaveAccessibleDescription(`${status.inbox} waiting`);
  expect(live.runs.length).toBeGreaterThan(0);
  await expect(runs).toHaveAccessibleDescription(`${live.runs.length} running`);
  expect(setup.counts.fail).toBeGreaterThan(0);
  const fails = `${setup.counts.fail} ${setup.counts.fail === 1 ? "check fails" : "checks fail"}`;
  const setupLink = (await systemStatus(page)).getByRole("link", {
    name: /^Setup/,
  });
  await expect(setupLink).toHaveText(`Setup${fails}`);
  await page.keyboard.press("Escape");
  await expect(inbox).toHaveAttribute("aria-current", "page");
  await expect(runs).not.toHaveAttribute("aria-current");
  await runs.click();
  await expect(page).toHaveURL(/\/runs$/);
  await expect(runs).toHaveAttribute("aria-current", "page");
  await expect(inbox).not.toHaveAttribute("aria-current");

  // New work opens the dialog on any page.
  await rail.getByRole("button", { name: "New work" }).click();
  const dialog = page.getByRole("dialog", { name: "New work" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // The theme switch overrides the OS theme and is remembered.
  await page.emulateMedia({ colorScheme: "light" });
  const root = page.locator("html");
  await rail.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(17, 16, 21)",
  );
  await page.screenshot({ path: testInfo.outputPath("shell-dark.png") });
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(
    rail.getByRole("button", { name: "Switch to light theme" }),
  ).toBeVisible();
  await rail.getByRole("button", { name: "Switch to light theme" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
  await page.screenshot({ path: testInfo.outputPath("shell-light.png") });

  // Narrow, the rail and sidebar are one drawer behind the menu button.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rail).toBeHidden();
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await drawer
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Inbox", exact: true })
    .click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/inbox(\?item=\d+)?$/);
  await page.getByRole("button", { name: "New work", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New work" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("shell-390.png") });
  // Widening closes an open drawer.
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(drawer).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(drawer).toBeHidden();
});

test("sidebar: factories as channels, agents at work; status in the top bar", async ({
  page,
}, testInfo) => {
  // Other specs' turns start and end meanwhile, so the page gets a fixed list:
  // the running runs of Work Items, and two of a Conversation, which has none.
  type Live = {
    id: number;
    agent: string;
    itemId: number | null;
    role: string;
  };
  const all = await (await page.request.get("./api/runs")).json();
  const running = await (
    await page.request.get("./api/runs?status=running")
  ).json();
  const ofItems = (running.runs as Live[]).filter((r) => r.itemId !== null);
  const turn = (all.runs as Live[]).find((r) => r.itemId === null);
  if (!turn) throw new Error("No Conversation turn");
  expect(ofItems.length).toBeGreaterThan(0);
  const live: Live[] = [
    ...ofItems,
    { ...turn, id: 9001, role: "foreman" },
    { ...turn, id: 9002, role: "title" },
  ];
  await page.route("**/api/runs?status=running", (route) =>
    route.fulfill({ json: { ...running, runs: live } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./f/harbor/blueprint");
  const sidebar = page.locator(".desktop-sidebar");
  const factories = sidebar.getByRole("navigation", { name: "Factories" });

  // The open factory is marked; its pages are the channel header's tabs.
  const harbor = factories.getByRole("link", { name: "harbor", exact: true });
  await expect(harbor).toHaveAttribute("aria-current", "true");
  await expect(
    factories.getByRole("link", { name: "default", exact: true }),
  ).not.toHaveAttribute("aria-current");
  await expect(factories.getByRole("group")).toHaveCount(0);
  await expect(
    factories.getByRole("link", { name: "Add a factory" }),
  ).toHaveAttribute("href", /\/factories\/new$/);

  // Agents at work: exactly the running runs, each linking to its item, or to
  // its own page when it has none.
  const agents = sidebar
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Agents at work" }) });
  const rows = agents.getByRole("link");
  await expect(rows).toHaveCount(live.length);
  for (const [index, run] of live.entries()) {
    const about =
      run.itemId !== null
        ? `#${run.itemId}`
        : run.role === "title"
          ? "Conversation title"
          : "Conversation";
    await expect(rows.nth(index)).toHaveText(
      new RegExp(`${run.agent} · ${about}\\s*working$`),
    );
    await expect(rows.nth(index)).toHaveAttribute(
      "href",
      run.itemId !== null
        ? new RegExp(`/items/${run.itemId}$`)
        : new RegExp(`/runs/${run.id}$`),
    );
  }
  await expect(agents).not.toContainText("No agent is running");
  // Each row's "working" shows in full, beside the longest text too.
  expect(
    await sidebar.evaluate((bar) => {
      const { right } = bar.getBoundingClientRect();
      return [...bar.querySelectorAll(".sidebar-presence")].map(
        (e) => e.getBoundingClientRect().right <= right,
      );
    }),
  ).toEqual(live.map(() => true));

  // The health panel keeps the old footer's facts.
  await expect(sidebar.locator("footer")).toHaveCount(0);
  const footer = await systemStatus(page);
  await expect(footer).toContainText("GitHub poll ·");
  await expect(footer).toContainText(/Telegram · (Not configured|Configured)/);
  await expect(footer).toContainText(/Slots · \d+\/\d+ busy/);
  await expect(footer).toContainText("Backup ·");
  await expect(footer.getByRole("link", { name: /^Setup/ })).toHaveAttribute(
    "href",
    /\/setup$/,
  );
  await page.keyboard.press("Escape");
  await expect(footer).toBeHidden();

  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await sidebar.screenshot({
      path: testInfo.outputPath(`sidebar-${theme}.png`),
    });
  }

  // With no run going, the section says so.
  await page.route("**/api/runs?status=running", (route) =>
    route.fulfill({ json: { runs: [], agents: [], truncated: false } }),
  );
  await page.reload();
  await expect(agents).toContainText("No agent is running");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("channel header: one row of daily tabs, Configure for the rest, phone scrolling", async ({
  page,
}, testInfo) => {
  const agents = await (
    await page.request.get("./api/f/default/agents")
  ).json();
  const automations = await (
    await page.request.get("./api/f/default/automations")
  ).json();
  const definition = await (
    await page.request.get("./api/f/default/definition")
  ).json();
  await page.setViewportSize({ width: 1440, height: 900 });
  const tabs = page.getByRole("tablist", { name: "Factory pages" });
  const tab = (name: string) =>
    tabs.getByRole("tab", { name: new RegExp(`^${name}`) });
  const configure = tabs.getByRole("button", { name: /^Configure/ });
  for (const [path, name] of [
    ["activity", "Activity"],
    ["blueprint", null],
    ["agents", "Agents"],
    ["automations", "Automations"],
    ["definition", null],
    ["settings", null],
  ] as const) {
    await page.goto(`./f/default/${path}`);
    await expect(
      page.getByRole("heading", { name: "default", exact: true }),
    ).toBeVisible();
    if (name) {
      await expect(tab(name)).toHaveAttribute("aria-selected", "true");
      await expect(tabs.locator('[aria-selected="true"]')).toHaveCount(1);
      await expect(configure).not.toHaveAttribute("data-active");
    } else {
      // Blueprint, Definition and Settings sit behind Configure.
      await expect(tabs.locator('[aria-selected="true"]')).toHaveCount(0);
      await expect(configure).toHaveAttribute("data-active", "true");
    }
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await page.locator(".channel-header").screenshot({
        path: testInfo.outputPath(`channel-${path}-${theme}.png`),
      });
    }
  }
  // The header is one row: no search or settings icons beside the name.
  await expect(
    page.getByRole("link", { name: "Factory settings" }),
  ).toHaveCount(0);
  // Counts are what each tab lists; Definition's problems show on Configure.
  await expect(tab("Agents")).toHaveText(`Agents${agents.length}`);
  await expect(tab("Automations")).toHaveText(
    `Automations${automations.length}`,
  );
  const problems = definition.errors.length + definition.warnings.length;
  await expect(configure).toHaveText(
    problems ? `Configure${problems}` : "Configure",
  );
  // A nested page keeps its tab selected; Configure's entries are links.
  await page.goto("./f/default/agents/review");
  await expect(tab("Agents")).toHaveAttribute("aria-selected", "true");
  await configure.click();
  const menu = page.getByRole("menu");
  for (const [name, path] of [
    ["Blueprint", "blueprint"],
    ["Connectors", "connectors"],
    ["Definition", "definition"],
    ["Settings", "settings"],
  ])
    await expect(
      menu.getByRole("menuitem", { name: new RegExp(`^${name}`) }),
    ).toHaveAttribute("href", new RegExp(`/f/default/${path}$`));
  await page.screenshot({ path: testInfo.outputPath("configure-menu.png") });
  await menu.getByRole("menuitem", { name: "Blueprint" }).click();
  await expect(page).toHaveURL(/\/f\/default\/blueprint$/);
  await expect(configure).toHaveAttribute("data-active", "true");

  // On a phone the tabs are the bottom navigation, which never scrolls (#43).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./f/default/activity");
  await expect(page.locator(".channel-tabs")).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Factory pages" });
  await expect(nav.getByRole("link")).toHaveCount(4);
  expect(await nav.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    false,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("channel-390.png"),
  });
});

test("palette: Ctrl K and Cmd K, filter, keyboard choice and Escape", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./inbox");
  const palette = page.getByRole("dialog", { name: "Search or jump to" });
  const input = palette.getByRole("combobox", { name: "Search or jump to" });
  const active = palette.locator('[role="option"][aria-selected="true"]');

  // Ctrl K from any page; typing filters; arrows and Enter choose. The
  // shortcut listens once the app has rendered.
  await expect(
    page.getByRole("button", { name: "Search or jump to", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("harbor");
  await expect(
    palette.getByRole("option", { name: /^harbor/ }).first(),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("palette-desktop.png") });
  await expect(active).toContainText("harbor");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);

  // Work items by title or number, from the top bar's button.
  const search = page
    .locator(".top-bar")
    .getByRole("button", { name: "Search or jump to" });
  await search.click();
  await input.fill("Smoke test work");
  await expect(active).toContainText("Smoke test work item");
  const id = (await active.textContent())?.match(/#(\d+)/)?.[1];
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/items/${id}$`));
  await page.keyboard.press("Meta+k");
  await expect(palette).toBeVisible();
  await input.fill(`#${id}`);
  await expect(active).toContainText("Smoke test work item");

  // Agents and pages; arrows move through the results.
  await input.fill("review");
  await expect(
    palette.getByRole("option", { name: /^review default$/ }),
  ).toBeVisible();
  await input.fill("runs");
  await expect(active).toContainText("Runs");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/runs$/);

  // Escape closes and gives focus back to where it was.
  await search.click();
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(search).toBeFocused();

  // The workspace name opens it too; the top bar's is the one search box.
  const sidebar = page.locator(".desktop-sidebar");
  await expect(
    sidebar.getByRole("button", { name: "Find a factory or Work Item…" }),
  ).toHaveCount(0);
  await sidebar
    .getByRole("button", { name: "Nakara: search or jump to" })
    .click();
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");

  // On a phone: the search icon, the same choices, no sideways scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await search.click();
  await expect(palette).toBeVisible();
  await input.fill("setup");
  await expect(active).toContainText("Setup");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("palette-390.png") });
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/setup$/);
  expect(errors).toEqual([]);
});

test("threads: feed, panel, composer and one at a time on a phone", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  type Thread = {
    id: number;
    title: string;
    source: string;
    group: string;
    needsYou: { kind: string };
    thread: { replies: number; poster: string };
  };
  const activity = await (
    await page.request.get("./api/f/default/items")
  ).json();
  const items: Thread[] = activity.items;

  // /f/<slug> opens Threads, the first tab, counting open work items.
  await page.goto("./f/default");
  await expect(page).toHaveURL(/\/f\/default\/threads$/);
  const tabs = page.getByRole("tablist", { name: "Factory pages" });
  const tab = tabs.getByRole("tab", { name: /^Threads/ });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(tab).toContainText(String(activity.summary.open));
  await expect(tabs.getByRole("tab").first()).toHaveText(/^Threads/);

  // Chat order (#230): it opens at its foot, scrolled down, the newest post
  // right above the composer.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollHeight -
          window.innerHeight -
          window.scrollY,
      ),
    )
    .toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  // The factory's tabs stay in view there.
  await expect(tab).toBeInViewport();
  const last = page.locator(".thread-day").last();
  await expect(last.locator(".thread-post").last()).toBeInViewport();
  // The days run oldest first: Today is the last divider.
  await expect(page.locator(".thread-day-label").last()).toHaveText("Today");
  // Older pages load as the top nears (#234): all of them, to count.
  await loadHistory(page);

  // One post per work item, with its poster, intake, number and replies.
  // Done Work Items sit collapsed in their day, and the ones waiting for the
  // Operator are pinned above the feed (#230), so the rest are posts.
  const open = items.filter((item) => item.group !== "complete");
  const waiting = open.filter((item) => item.needsYou.kind !== "none");
  const posted = open.filter((item) => item.needsYou.kind === "none");
  const replied = posted.find((item) => item.thread.replies > 0);
  if (!replied) throw new Error("The fixture has an item with replies");
  const post = page.locator(`#thread-${replied.id}`);
  await expect(post).toContainText(replied.title);
  await expect(post).toContainText(`#${replied.id}`);
  await expect(post).toContainText(replied.thread.poster);
  await expect(post).toContainText(
    `${replied.thread.replies} ${replied.thread.replies === 1 ? "reply" : "replies"}`,
  );
  await expect(post).toContainText("Last reply");
  await expect(
    page.locator(".thread-post:not(.thread-post-conversation)"),
  ).toHaveCount(posted.length);
  await expect(page.locator(".thread-day-label").first()).toBeAttached();
  // Items waiting for the Operator are pinned above the feed, a link each,
  // oldest first; past three the strip starts folded (#230).
  expect(waiting.length).toBeGreaterThan(0);
  const needsYou = page.getByRole("navigation", { name: /^Needs you/ });
  await expect(needsYou).toBeInViewport();
  const fold = needsYou.getByRole("button", { name: /^Needs you/ });
  await expect(fold).toHaveAttribute(
    "aria-expanded",
    String(waiting.length <= 3),
  );
  if (waiting.length > 3) await fold.click();
  await expect(needsYou.getByRole("link")).toHaveCount(waiting.length);
  await toFoot(page);
  await page.screenshot({ path: testInfo.outputPath("threads-feed.png") });
  // A pinned link opens its thread in the panel.
  const first = waiting[0];
  if (!first) throw new Error("The fixture has an item waiting");
  await needsYou.getByRole("link", { name: first.title }).click();
  await expect(page).toHaveURL(new RegExp(`\\?item=${first.id}$`));
  await expect(
    page.getByRole("complementary", { name: `Work item #${first.id}` }),
  ).toBeVisible();
  await expect(
    needsYou.getByRole("link", { name: first.title }),
  ).toHaveAttribute("aria-current", "page");
  await page
    .getByRole("complementary", { name: `Work item #${first.id}` })
    .getByRole("link", { name: "Close thread" })
    .click();
  await expect(needsYou.getByRole("link", { name: first.title })).toBeFocused();
  // Done Work Items are one collapsed row per day; a row opens its day.
  const done = items.length - open.length;
  if (done > 0) {
    const rows = page.locator(".thread-done-row");
    await expect(rows.first()).toHaveAttribute("aria-expanded", "false");
    await rows.first().click();
    await expect(rows.first()).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.locator(".thread-done-day .thread-post").first(),
    ).toBeVisible();
    await rows.first().click();
  }

  // Selecting a post opens it beside the feed; a reload keeps it.
  await post.getByRole("link", { name: replied.title }).click();
  await expect(page).toHaveURL(
    new RegExp(`/f/default/threads\\?item=${replied.id}$`),
  );
  const panel = page.getByRole("complementary", {
    name: `Work item #${replied.id}`,
  });
  await expect(panel.getByRole("heading", { level: 1 })).toContainText(
    replied.title,
  );
  await expect(post.getByRole("link", { name: replied.title })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator('.thread-post a[aria-current="page"]')).toHaveCount(
    1,
  );
  await expect(page.locator(".thread-column")).toBeVisible();
  await expect(post).toBeInViewport();
  const box = await panel.boundingBox();
  expect(box?.width).toBe(460);
  await page.screenshot({ path: testInfo.outputPath("threads-panel.png") });
  await page.reload();
  await expect(panel.getByRole("heading", { level: 1 })).toContainText(
    replied.title,
  );
  // Closing returns to the feed, and to the post.
  await panel.getByRole("link", { name: "Close thread" }).click();
  await expect(page).toHaveURL(/\/f\/default\/threads$/);
  await expect(panel).toHaveCount(0);
  await expect(post.getByRole("link", { name: replied.title })).toBeFocused();
  // Escape closes it too.
  await post.getByRole("link", { name: replied.title }).click();
  await panel.getByRole("link", { name: "Open as a page" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // The dialog button carries the composer's text over, in New work mode.
  await page
    .getByRole("radiogroup", { name: "Composer" })
    .getByRole("radio", { name: "New work" })
    .click();
  const composer = page.getByLabel("New work for #default");
  await expect(composer).toHaveAttribute(
    "placeholder",
    "Describe new work for #default…",
  );
  await composer.fill("Threads composer check\nWith a second line.");
  await page.getByRole("button", { name: "Repository, Budget, Spec…" }).click();
  const dialog = page.getByRole("dialog", { name: "New work" });
  await expect(dialog.getByLabel("Title")).toHaveValue(
    "Threads composer check",
  );
  await expect(dialog.getByRole("textbox", { name: /^Request/ })).toHaveValue(
    "Threads composer check\nWith a second line.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  // Shift+Enter is a new line; Enter starts the work item and opens it.
  await composer.press("Shift+Enter");
  await expect(composer).toHaveValue(
    "Threads composer check\nWith a second line.\n",
  );
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/f\/default\/threads\?item=\d+$/);
  const created = Number(new URL(page.url()).searchParams.get("item"));
  await expect(composer).toHaveValue("");
  await expect(
    page.getByRole("complementary", { name: `Work item #${created}` }),
  ).toContainText("Threads composer check");
  await expect(page.locator(`#thread-${created}`)).toContainText(
    "Threads composer check",
  );
  await expect(
    page.locator(`#thread-${created}`).locator(".thread-poster"),
  ).toHaveText("You");
  await expect(page.locator(`#thread-${created}`)).toBeInViewport({
    ratio: 1,
  });
  const item = await (await page.request.get(`./api/items/${created}`)).json();
  expect(item.factory).toBe("default");
  expect(item.request).toBe("Threads composer check\nWith a second line.");

  // Dark theme.
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({ path: testInfo.outputPath("threads-dark.png") });
  await page.getByRole("button", { name: "Switch to light theme" }).click();

  // On a phone: the feed, or the thread with a way back.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./f/default/threads");
  await loadHistory(page);
  await expect(post).toBeVisible();
  await post.getByRole("link", { name: replied.title }).click();
  await expect(post).toBeHidden();
  await expect(panel.getByRole("heading", { level: 1 })).toContainText(
    replied.title,
  );
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("threads-390-panel.png") });
  await panel.getByRole("link", { name: "Threads" }).click();
  await expect(panel).toHaveCount(0);
  await expect(post).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("threads-390.png") });
  expect(errors).toEqual([]);
});
