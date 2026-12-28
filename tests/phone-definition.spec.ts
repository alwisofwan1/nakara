// What Agents and Automations write from a phone (#44), checked in the files:
// each save, switch, creation and deletion is done by a tap on its control.
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, type Route } from "@playwright/test";
import { reloadHarbor, test } from "./harbor.ts";
import { asksAgain, overlaps, slowToasts, within } from "./phone.ts";

test.describe.configure({ timeout: 90_000 });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const toast = (page: Page, title: string | RegExp) =>
  page.locator(".toast").filter({ hasText: title });
const bar = (page: Page) =>
  page.getByRole("region", { name: "Unsaved changes" });
const pane = (page: Page) => page.locator(".automation-pane");
const row = (page: Page, name: string) =>
  page.locator(".phone-item").filter({
    has: page.getByRole("button", { name, exact: true }),
  });
const open = async (page: Page, name: string) => {
  await row(page, name).getByRole("button", { name, exact: true }).click();
  await expect(pane(page)).toBeVisible();
};
const gone = (path: string) =>
  access(path).then(
    () => false,
    () => true,
  );

/**
 * Holds every later answer to `path` until it is let go: a save must not need
 * the refetch behind it, and an old answer must not undo what is newer.
 */
async function holdReads(page: Page, path: string) {
  let letGo = () => {};
  const held = new Promise<void>((done) => {
    letGo = done;
  });
  let asked = false;
  let letThrough = false;
  const reading = new Set<Promise<void>>();
  const url = `**/api/f/harbor/${path}`;
  const answerLater = async (route: Route) => {
    // Read now, answered later: by then it is stale.
    const response = await route.fetch();
    asked = true;
    await held;
    await route.fulfill({ response });
  };
  const hold = (route: Route) => {
    if (letThrough || route.request().method() !== "GET")
      return route.fallback();
    const answer = answerLater(route);
    reading.add(answer);
    return answer;
  };
  await page.route(url, hold);
  // Later reads go straight through: none is on its way when the test ends.
  const release = async () => {
    letThrough = true;
    letGo();
    await Promise.all(reading);
  };
  return { asked: () => asked, release };
}

test("one agent: the tabs, Discard, and two saves in a row", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "agents/review/agent.md");
  await page.goto("./f/harbor/agents/review");
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  const saved = await prompt.inputValue();
  await expect(bar(page)).toHaveCount(0);

  await prompt.fill("Thrown away.");
  await bar(page).getByRole("button", { name: "Discard" }).click();
  await expect(prompt).toHaveValue(saved);
  await expect(bar(page)).toHaveCount(0);

  const save = bar(page).getByRole("button", { name: "Save changes" });
  await prompt.fill("The first text.");
  await save.click();
  // No wait: typed while the first save is on its way.
  await prompt.fill("The second text.");
  await expect.poll(() => readFile(file, "utf8")).toContain("The first text.");
  await expect(prompt).toHaveValue("The second text.");
  await save.click();
  await expect.poll(() => readFile(file, "utf8")).toContain("The second text.");
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(prompt).toHaveValue("The second text.");
});

test("one agent: a second save, while the reads after the first are interrupted", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "agents/review/agent.md");
  await page.goto("./f/harbor/agents/review");
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  const save = bar(page).getByRole("button", { name: "Save changes" });
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 409) refused.push(response.url());
  });
  await prompt.fill("The first text.");
  const reads = await holdReads(page, "agents/review");
  await save.click();
  await prompt.fill("The second text.");
  await expect.poll(() => readFile(file, "utf8")).toContain("The first text.");
  // A live event asks again before the save's own read is answered, which
  // ends that read; no newer one has arrived when the second save goes out.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(save).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await save.click();
  await expect.poll(() => readFile(file, "utf8")).toContain("The second text.");
  await reads.release();
  await expect(bar(page)).toHaveCount(0);
  await expect(prompt).toHaveValue("The second text.");
  expect(refused).toEqual([]);
});

test("one agent: every setting saved and there after a reload; a conflict reloads", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "agents/review/agent.md");
  await page.goto("./f/harbor/agents/review");
  const settings = page.getByRole("tab", { name: "Settings" });
  await settings.click();
  const description = page.getByRole("textbox", { name: "Description" });
  const model = page.getByRole("button", { name: "Model" });
  const runner = page.getByRole("combobox", { name: "Runner" });
  const spawnable = page.getByRole("combobox", { name: "Spawnable by" });
  const timeout = page.getByRole("spinbutton", { name: "Idle timeout" });
  await description.fill("Reads every change.");
  await model.click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker.getByRole("tab", { name: "Claude" }).click();
  await picker.getByRole("button", { name: /^Sonnet 5\.5/ }).click();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await runner.selectOption("docker");
  await spawnable.selectOption("some");
  await page.getByRole("checkbox", { name: "spec" }).click();
  await timeout.fill("15");
  await bar(page).getByRole("button", { name: "Save changes" }).click();
  await expect(bar(page)).toHaveCount(0);
  await page.reload();
  await settings.click();
  await expect(description).toHaveValue("Reads every change.");
  await expect(model).toContainText("Sonnet 5.5");
  await expect(runner).toHaveValue("docker");
  await expect(spawnable).toHaveValue("some");
  await expect(page.getByRole("checkbox", { name: "spec" })).toBeChecked();
  await expect(timeout).toHaveValue("15");
  await expect(page.locator(".phone-head-note")).toHaveText(
    "Reads every change.",
  );

  // Changed on disk meanwhile: nothing is lost, and Reload shows it.
  const onDisk = (await readFile(file, "utf8")).replace(
    "Reads every change.",
    "Changed on disk.",
  );
  await writeFile(file, onDisk);
  await description.fill("Too late.");
  await bar(page).getByRole("button", { name: "Save changes" }).click();
  const conflict = page
    .getByRole("alert")
    .filter({ hasText: "changed on disk since this form was loaded" });
  await expect(conflict).toBeVisible();
  expect(await readFile(file, "utf8")).toBe(onDisk);
  await conflict.getByRole("button", { name: "Reload" }).click();
  await expect(conflict).toHaveCount(0);
  await expect(description).toHaveValue("Changed on disk.");
  await expect(bar(page)).toHaveCount(0);
});

test("one agent: a run and its automations open from the tabs", async ({
  page,
}) => {
  await page.goto("./f/default/agents/implement");
  await page.getByRole("tab", { name: "Automations" }).click();
  await expect(page.getByRole("tabpanel")).toContainText(
    "No automations use this agent.",
  );
  await page.getByRole("tab", { name: "Runs" }).click();
  const run = page
    .getByRole("tabpanel")
    .getByRole("link", { name: "Run #1", exact: true });
  await run.click();
  await expect(page).toHaveURL(/\/runs\/1$/);
  await page.goto("./f/default/agents/foreman");
  await page.getByRole("tab", { name: "Automations" }).click();
  await expect(page.getByRole("tabpanel")).toContainText("issue-labeled");
});

test("create and delete an agent", async ({ page, harborDir }) => {
  const file = join(harborDir, "agents/phone-docs/agent.md");
  await page.goto("./f/harbor/agents");
  await page.getByRole("link", { name: "New agent" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("phone-docs");
  await page
    .getByRole("combobox", { name: "Agent type" })
    .selectOption("CUSTOM");
  await page.getByRole("textbox", { name: "Description" }).fill("Writes docs.");
  await page.getByRole("textbox", { name: "Prompt" }).fill("Write the docs.");
  await page.getByRole("button", { name: "Create agent" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "phone-docs" }),
  ).toBeVisible();
  expect(await readFile(file, "utf8")).toContain("Write the docs.");

  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Delete agent" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Keep agent" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await gone(file)).toBe(false);
  await page.getByRole("button", { name: "Delete agent" }).click();
  await dialog.getByRole("button", { name: "Delete agent" }).click();
  await expect(page).toHaveURL(/\/f\/harbor\/agents$/);
  await expect(page.locator(".phone-item").first()).toBeVisible();
  await expect(page.getByText("phone-docs", { exact: true })).toHaveCount(0);
  expect(await gone(file)).toBe(true);
});

test("create and delete an automation: its details open, and Back is the list", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "automations/phone-report/automation.md");
  await page.goto("./f/harbor/automations");
  await page.getByRole("button", { name: "New automation" }).click();
  const create = page.getByRole("button", { name: "Create automation" });
  await page.getByLabel("Display name", { exact: true }).fill("Phone report");
  await expect(create).toBeDisabled();
  await page.getByRole("button", { name: "Schedule" }).click();
  await page.getByRole("textbox", { name: /^Schedule/ }).fill("0 9 * * 1");
  await page.getByLabel(/^Instructions/).fill("Report on Mondays.");
  await create.click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Phone report" }),
  ).toBeVisible();
  expect(await readFile(file, "utf8")).toContain("Report on Mondays.");

  // One Back closes the details that followed the form.
  await page.goBack();
  await expect(pane(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/f\/harbor\/automations$/);
  const name = page.getByRole("button", { name: "Phone report", exact: true });
  await expect(name).toBeFocused();

  await name.click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Keep" }).click();
  expect(await gone(file)).toBe(false);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Delete phone-report?")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  await expect(page.locator(".phone-item").first()).toBeVisible();
  await expect(name).toHaveCount(0);
  expect(await gone(file)).toBe(true);
  // The entry of the details is gone with them.
  await expect(page).toHaveURL(/\/f\/harbor\/automations$/);
});

test("Automations: a row's switch saves, twice in a row, and opens nothing", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "automations/telegram-request/automation.md");
  await page.goto("./f/harbor/automations");
  const toggle = row(page, "Telegram request").getByRole("switch");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(pane(page)).toHaveCount(0);
  await expect.poll(() => readFile(file, "utf8")).toContain("enabled: false");
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => readFile(file, "utf8")).toContain("enabled: true");
  await expect(pane(page)).toHaveCount(0);
  await expect(toast(page, "The switch was not saved")).toHaveCount(0);
});

test("one automation: its settings, each trigger, Discard, and what a reload shows", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "automations/telegram-request/automation.md");
  await page.goto("./f/harbor/automations");
  await open(page, "Telegram request");
  const form = page.getByRole("form", { name: "Automation settings" });
  const name = form.getByRole("textbox", { name: /^Name/ });
  const save = form.getByRole("button", { name: "Save", exact: true });
  // It stays until the save and its refetch are done.
  const discard = form.getByRole("button", { name: "Discard" });
  await name.fill("Thrown away");
  await discard.click();
  await expect(name).toHaveValue("Telegram request");
  await expect(discard).toHaveCount(0);

  await name.fill("Phone request");
  await form
    .getByRole("combobox", { name: /^Starts with/ })
    .selectOption("triage");
  await save.click();
  await expect(discard).toHaveCount(0);
  expect(await readFile(file, "utf8")).toContain("Phone request");
  for (const [kind, field, value, written] of [
    ["GitHub label", /^Label/, "phone", "phone"],
    ["Schedule", /^Schedule/, "0 9 * * 1", "0 9 * * 1"],
    ["Slack", /^Slack member/, "U0123ABC", "U0123ABC"],
    ["Telegram", null, "", "provider: telegram"],
  ] as const) {
    await form.getByRole("button", { name: kind, exact: true }).click();
    if (field) await form.getByRole("textbox", { name: field }).fill(value);
    await save.click();
    await expect(discard, kind).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await readFile(file, "utf8"), kind).toContain(written);
  }
  await page.reload();
  await open(page, "Phone request");
  await expect(name).toHaveValue("Phone request");
  await expect(
    form.getByRole("combobox", { name: /^Starts with/ }),
  ).toHaveValue("triage");
  await expect(
    form.getByRole("button", { name: "Telegram", pressed: true }),
  ).toBeVisible();
});

test("one automation: instructions saved twice before a refetch, and after a stale one", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "automations/telegram-request/automation.md");
  await page.goto("./f/harbor/automations");
  await open(page, "Telegram request");
  const text = pane(page).getByLabel(/^Instructions/);
  const save = pane(page).getByRole("button", { name: "Save instructions" });
  const discard = pane(page).getByRole("button", { name: "Discard" });
  const reads = await holdReads(page, "automations");
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 409) refused.push(response.url());
  });
  // Asked before the save and answered after it: what it says is old.
  await asksAgain(page, reads.asked);
  await text.fill("The first text.");
  await save.click();
  await expect.poll(() => readFile(file, "utf8")).toContain("The first text.");
  // The save's own refetch waits too. Typed meanwhile, this text stays.
  await text.fill("The second text.");
  await reads.release();
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => readFile(file, "utf8")).toContain("The second text.");
  await expect(discard).toHaveCount(0);
  await text.fill("The third text.");
  await save.click();
  await expect.poll(() => readFile(file, "utf8")).toContain("The third text.");
  await expect(discard).toHaveCount(0);
  expect(refused).toEqual([]);
  await page.reload();
  await open(page, "Telegram request");
  await expect(text).toHaveValue("The third text.");

  // A conflict shows here, and Reload brings the file.
  await writeFile(
    file,
    (await readFile(file, "utf8")).replace("third text", "text on disk"),
  );
  await text.fill("Too late.");
  await save.click();
  const conflict = pane(page)
    .getByRole("alert")
    .filter({ hasText: "changed on disk since this pane was loaded" });
  await expect(conflict).toBeVisible();
  await conflict.getByRole("button", { name: "Reload" }).click();
  await expect(conflict).toHaveCount(0);
  await expect(text).toHaveValue("The text on disk.");
});

test("one automation: Enabled and Run now, for a schedule and for an event", async ({
  page,
  harborDir,
}) => {
  await writeFile(
    join(harborDir, "automations/weekly-health-check/automation.md"),
    '---\ndisplayName: Weekly phone check\nenabled: true\ntriggers:\n  - provider: schedule\n    event: cron_fired\n    schedule:\n      cron: "0 2 * * 1"\n---\nCheck.\n',
  );
  await reloadHarbor(page.request);
  await page.goto("./f/harbor/automations");
  await open(page, "Weekly phone check");
  const enabled = pane(page).getByRole("switch", { name: "Enabled" });
  const run = pane(page).getByRole("button", { name: "Run now" });
  const hint = pane(page).getByText("Disabled automations do not run.");
  await expect(hint).toHaveCount(0);
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  await expect(hint).toBeVisible();
  await expect(run).toBeDisabled();
  await expect(enabled).toBeEnabled();
  await enabled.click();
  await expect(run).toBeEnabled();
  await expect(hint).toHaveCount(0);
  await run.click();
  await expect(toast(page, /Work item #\d+ created/)).toBeVisible();
  await expect(
    pane(page).getByRole("link", { name: /Weekly phone check/ }),
  ).toBeVisible();

  // An event has no request of its own: New work asks for it.
  await page.goBack();
  await open(page, "Telegram request");
  await run.click();
  const work = page.getByRole("dialog", { name: "New work" });
  // The dialog takes Escape over from the pane a render after it shows, sooner
  // than anyone can press it, but not than a test.
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(done)),
        ),
      ),
  );
  await page.keyboard.press("Escape");
  await expect(work).toHaveCount(0);
  await expect(pane(page)).toBeVisible();
});

test("phone stacking: the save bar, three toasts and the keyboard at 360px", async ({
  page,
  harborDir,
}) => {
  const file = join(harborDir, "agents/review/agent.md");
  const parts = [
    ".phone-header",
    ".phone-save-bar",
    ".toast:nth-last-child(1 of .toast)",
  ];
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  // Three switches that are not saved: three toasts.
  await page.route("**/api/f/harbor/automations/*", (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "internal", message: "The disk is full" } },
    }),
  );
  await page.goto("./f/harbor/automations");
  const toggle = row(page, "Telegram request").getByRole("switch");
  for (const count of [1, 2, 3]) {
    await toggle.click();
    await expect(page.locator(".toast")).toHaveCount(count);
    await expect(toggle).toBeEnabled();
  }
  await within(page, "/f/harbor/agents");
  await page.getByRole("link", { name: "review", exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "Prompt" });
  await prompt.fill("Saved beside three toasts.");
  const whole = async () => {
    await expect.poll(() => overlaps(page, parts)).toEqual([]);
    for (const part of [bar(page), page.locator(".toast").last()])
      await expect(part).toBeInViewport({ ratio: 1 });
  };
  await whole();
  // A phone's browser folds its own bar away.
  const inset = await page.addStyleTag({
    content: ":root { --safe-bottom: 34px !important }",
  });
  await expect
    .poll(() =>
      bar(page)
        .getByRole("button", { name: "Save changes" })
        .evaluate((save) => save.getBoundingClientRect().bottom),
    )
    .toBeLessThanOrEqual(640 - 34);
  await whole();
  await inset.evaluate((style) => (style as Element).remove());
  await whole();

  // The keyboard takes 300px: the bar stands on it.
  await prompt.focus();
  await page.setViewportSize({ width: 360, height: 340 });
  await expect(page.locator(":root[data-keyboard]")).toHaveCount(1);
  await expect(bar(page)).toBeInViewport({ ratio: 1 });
  await expect.poll(() => overlaps(page, parts)).toEqual([]);
  await page.setViewportSize({ width: 360, height: 640 });

  await expect(page.locator(".toast")).toHaveCount(3);
  await bar(page).getByRole("button", { name: "Save changes" }).click();
  await expect(toast(page, "Agent saved")).toBeVisible();
  // The older toasts still stood there when the tap landed.
  await expect(toast(page, "The switch was not saved").first()).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  expect(await readFile(file, "utf8")).toContain("Saved beside three toasts.");
});
