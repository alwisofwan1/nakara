// Activity, Agents and Automations on a phone (#44): nothing goes sideways or
// under the dock, every state says what to do, and the way back leads where
// the Operator was. What writes the definition is in phone-definition.spec.ts.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { lowContrastTexts } from "./contrast.ts";
import {
  type Activity,
  FIGURES,
  LONG_NAME,
  LONG_TITLE,
  live,
  longActivity,
  longAgent,
  longAgents,
  longAutomations,
} from "./phone-fixtures.ts";
import {
  asksAgain,
  noSidewaysScroll,
  overlaps,
  PHONES,
  pick,
  slowToasts,
} from "./phone.ts";

// Each walks many screens; a failed request is asked again for 7 s first.
test.describe.configure({ timeout: 60_000 });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const answer = (page: Page, path: string, json: unknown) =>
  page.route(`**/api/f/default/${path}`, (route) => route.fulfill({ json }));
const refuse = (page: Page, path: string) =>
  page.route(`**/api/f/default/${path}`, (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "internal", message: "The disk is full" } },
    }),
  );
/** Another test's change asks again, and a failure then takes longer to show. */
const quiet = (page: Page) => page.route("**/api/events", () => {});
const head = (page: Page) => page.locator(".phone-head");
const nav = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Factory pages" })
    .getByRole("link", { name });
const row = (page: Page, title: string) =>
  page.locator(".phone-item").filter({ hasText: title });
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** The page's own boxes that reach past the screen, clipped ones too. */
const spills = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main *")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) return false;
        if (element.closest(".sr-only, svg")) return false;
        if (box.right <= innerWidth + 1 && box.left >= -1) return false;
        for (let e = element.parentElement; e; e = e.parentElement) {
          const { overflowX } = getComputedStyle(e);
          // A box that scrolls, or that ends its text with "…", holds it.
          if (/auto|scroll|hidden/.test(overflowX) && e.tagName !== "MAIN")
            return false;
        }
        return true;
      })
      .map((e) => `${e.tagName}.${e.className}`),
  );

/** V1 and V2 on the page as it is now. */
async function fits(page: Page, name: string) {
  await noSidewaysScroll(page);
  expect(await spills(page), name).toEqual([]);
  const choices = await page
    .locator(".phone-choices > *")
    .evaluateAll((rows) => rows.map((r) => r.scrollWidth - r.clientWidth));
  expect(Math.max(0, ...choices), `${name}: choices`).toBe(0);
  expect(
    await overlaps(page, [
      ".phone-head-label > *",
      ".phone-head-row > .phone-head-pill",
    ]),
    name,
  ).toEqual([]);
}

/** The Work Items of `./f/default/items`, at rest: other tests start runs. */
async function still(page: Page, change: Partial<Activity> = {}) {
  const activity = { ...(await live(page, "items")), ...change } as Activity;
  await answer(page, "items", activity);
  return activity;
}

for (const size of PHONES)
  test(`no phone page scrolls sideways at ${size.width}px, with the longest values`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await answer(page, "items", await longActivity(page));
    await answer(page, "agents", await longAgents(page));
    await answer(page, `agents/${LONG_NAME}`, await longAgent(page));
    await answer(page, "automations", await longAutomations(page));

    await page.goto("./f/default/activity");
    await expect(page.getByText(LONG_TITLE.slice(0, 60))).not.toHaveCount(0);
    await fits(page, "Activity");
    for (const summary of await page.locator("main summary").all())
      await summary.click();
    await page.getByRole("button", { name: /^Show all/ }).click();
    await fits(page, "Activity, unfolded");

    await page.goto("./f/default/agents");
    await expect(row(page, `1${LONG_NAME}`.slice(0, 63))).toBeVisible();
    await fits(page, "Agents");
    await page.goto(`./f/default/agents/${LONG_NAME}`);
    for (const tab of ["Prompt", "Automations", "Runs", "Settings"]) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await fits(page, `an agent's ${tab}`);
    }
    await page.getByRole("textbox", { name: "Description" }).fill(LONG_TITLE);
    await expect(page.locator(".phone-save-bar")).toBeVisible();
    await fits(page, "an agent, unsaved");
    await page.goto("./f/default/agents/new");
    await page.getByRole("textbox", { name: "Name" }).fill(LONG_NAME);
    await fits(page, "New agent");

    await page.goto("./f/default/automations");
    await expect(row(page, LONG_TITLE.slice(0, 60))).toBeVisible();
    await fits(page, "Automations");
    // A name takes at most two lines, on the page's head too.
    const lines = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate(
          (name) =>
            name.getBoundingClientRect().height /
            Number.parseFloat(getComputedStyle(name).lineHeight),
        );
    expect(await lines(".phone-item .thread-title")).toBeLessThan(2.1);
    await row(page, LONG_TITLE.slice(0, 60))
      .getByRole("button")
      .first()
      .click();
    await expect(page.locator(".automation-pane")).toBeVisible();
    expect(await lines(".phone-head-main")).toBeLessThan(2.1);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await fits(page, "an automation");
    await page.goBack();
    await page.getByRole("button", { name: "New automation" }).click();
    await page.getByLabel("Display name", { exact: true }).fill(LONG_TITLE);
    await page.getByRole("button", { name: "Schedule" }).click();
    await fits(page, "New automation");
  });

test("Activity filters: every source, Hide complete, and Show all", async ({
  page,
}) => {
  const { items } = await still(page);
  const all = items.map((item) => ({
    ...item,
    // No item of the fixture comes from here in this test.
    source: item.source === "telegram" ? "manual" : item.source,
  }));
  await answer(page, "items", { ...(await live(page, "items")), items: all });
  await page.goto("./f/default/activity");
  const rows = page.locator(".phone-item");
  await expect(rows).toHaveCount(all.length);
  const sources = page.getByRole("radiogroup", { name: "Source" });
  for (const name of ["GitHub", "Schedule", "Manual"]) {
    const source = name.toLowerCase();
    await sources.getByText(name, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`source=${source}`));
    await expect(rows).toHaveCount(
      all.filter((item) => item.source === source).length,
    );
  }
  await sources.getByText("All", { exact: true }).click();
  await expect(page).not.toHaveURL(/source=/);
  await expect(rows).toHaveCount(all.length);

  const complete = page.getByRole("region", { name: "Complete" });
  const hide = page.getByRole("button", { name: "Hide complete" });
  await expect(complete).toBeVisible();
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/hideComplete=true/);
  await expect(complete).toHaveCount(0);
  await hide.click();
  await expect(page).not.toHaveURL(/hideComplete/);
  await expect(complete).toBeVisible();

  await hide.click();
  await sources.getByText("Telegram", { exact: true }).click();
  const none = page.getByRole("region", { name: "No match" });
  await expect(none).toContainText("No work items match these filters.");
  await none.getByRole("button", { name: "Show all" }).click();
  await expect(page).not.toHaveURL(/source=|hideComplete/);
  await expect(rows).toHaveCount(all.length);
});

test("Activity list: a stage folds, a chip opens its own link, and texts unfold", async ({
  page,
  baseURL,
}) => {
  const { items } = await still(page);
  // The chip stays on this server; a link elsewhere needs a network.
  const url = new URL("runs/1", baseURL).href;
  const [first, ...rest] = items;
  await still(page, {
    ...FIGURES,
    items: [
      {
        ...first,
        id: first?.id ?? 0,
        source: "manual",
        title: "An item with a link",
        group: "triage",
        chips: [{ kind: "pr", label: "PR #7", icon: "commit", url }],
      },
      ...rest,
    ],
  });
  await page.goto("./f/default/activity");
  const triage = page.getByRole("region", { name: "Triage" });
  const fold = triage.getByRole("button", { name: /^Triage/ });
  await fold.click();
  await expect(row(page, "An item with a link")).toBeHidden();
  await fold.click();
  await expect(row(page, "An item with a link")).toBeVisible();

  for (const [name, words] of [
    ["Outcomes", "Runs on codex, qwen, or pi"],
    ["Scores", "only a picked attempt is judged"],
    ["Learning", "A proposal still waited"],
  ] as const) {
    const section = page.locator(".phone-section").filter({
      has: page.getByRole("region", { name, exact: true }),
    });
    const text = section.getByText(words);
    await expect(text).toBeHidden();
    await section.getByText("About these numbers").click();
    await expect(text).toBeVisible();
  }
  const lessons = page.getByRole("region", { name: "Lessons" });
  await lessons.getByText("Why this lesson exists").first().click();
  await expect(
    lessons.getByText("The mistake behind lesson").first(),
  ).toBeVisible();
  const some = await lessons.locator(".lesson").count();
  await lessons.getByRole("button", { name: "Show all 9 lessons" }).click();
  await expect(lessons.locator(".lesson")).toHaveCount(9);
  await lessons.getByRole("button", { name: /^Show/ }).click();
  await expect(lessons.locator(".lesson")).toHaveCount(some);
  await lessons.getByRole("link", { name: "Edit lessons" }).click();
  await expect(page).toHaveURL(/\/f\/default\/lessons$/);

  await page.goBack();
  await page.getByRole("link", { name: "PR #7" }).click();
  await expect(page).toHaveURL(url);
});

test("Activity: the first Work Item stands above the figures", async ({
  page,
}) => {
  await still(page, FIGURES);
  await page.goto("./f/default/activity");
  const title = page.locator(".phone-item .thread-title").first();
  await expect(title).toBeVisible();
  const box = await title.boundingBox();
  expect((box?.y ?? 999) + (box?.height ?? 999)).toBeLessThanOrEqual(360);
  const outcomes = page.getByRole("region", { name: "Outcomes" });
  expect((await outcomes.boundingBox())?.y).toBeGreaterThan(box?.y ?? 0);
});

test("Agents: the Foreman from the head, an agent from its row, New agent and Cancel", async ({
  page,
}) => {
  await page.goto("./f/default/agents");
  const title = (name: string) =>
    page.getByRole("heading", { level: 1, name, exact: true });
  await expect(title("Agents")).toBeVisible();
  // The whole head is the Foreman's link, its chevron too.
  await page.locator(".phone-head-chevron").click();
  await expect(title("foreman")).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/foreman$/);
  const back = head(page).getByRole("link", { name: "Agents" });
  await back.click();
  await expect(title("Agents")).toBeVisible();
  // The row opens where its text is not, too.
  const chevron = row(page, "implement").locator(".phone-item-chevron");
  const at = await chevron.boundingBox();
  await page.touchscreen.tap((at?.x ?? 0) + 8, (at?.y ?? 0) + 8);
  await expect(title("implement")).toBeVisible();
  await back.click();
  await page.getByRole("link", { name: "New agent" }).click();
  await expect(title("New agent")).toBeVisible();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(title("Agents")).toBeVisible();
  await expect(page).toHaveURL(/\/agents$/);
});

test("thread and back: Activity as it was, from the arrow, Back, and a reload", async ({
  page,
}) => {
  const { items } = await still(page);
  const [first] = items;
  // Enough complete rows to scroll, and a real thread behind each.
  await still(page, {
    items: Array.from({ length: 30 }, (_, index) => ({
      ...first,
      id: items[index % items.length]?.id ?? 1,
      title: `Closed item ${index}`,
      group: "complete",
      source: "manual",
    })),
  });
  await page.goto("./f/default/activity");
  await page
    .getByRole("radiogroup", { name: "Source" })
    .getByText("Manual", { exact: true })
    .click();
  const stage = page.getByRole("button", { name: /^Complete/ });
  await expect(stage).toHaveAttribute("aria-expanded", "false");
  await stage.click();
  const target = row(page, "Closed item 20");
  await target.scrollIntoViewIfNeeded();
  const was = await scrollY(page);
  expect(was).toBeGreaterThan(100);

  const arrow = page.getByRole("link", { name: "Back to Activity" });
  const open = async () => {
    await target.getByRole("link").first().click();
    await expect(page).toHaveURL(/\/threads\?item=\d+/);
    await expect(arrow).toBeVisible();
  };
  const asItWas = async () => {
    await expect(page).toHaveURL(/\/activity\?source=manual$/);
    await expect(stage).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => scrollY(page)).toBe(was);
  };
  await open();
  await arrow.click();
  await asItWas();
  await open();
  await page.goBack();
  await asItWas();
  // New work opened and closed in the thread changes nothing.
  await open();
  await pick(page, "Thread menu", "New work");
  await expect(page.getByRole("dialog", { name: "New work" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "New work" })).toHaveCount(0);
  await arrow.click();
  await asItWas();
  // A reload forgets the place in the list, not where the thread came from.
  await open();
  await page.reload();
  await arrow.click();
  await expect(page).toHaveURL(/\/activity\?source=manual$/);

  await page.goto("./f/default/threads");
  await page.locator(".phone-row a").first().click();
  await expect(
    page.getByRole("link", { name: "Back to Threads" }),
  ).toBeVisible();
});

test("thread and back: from an automation's recent items", async ({ page }) => {
  await page.goto("./f/default/automations");
  await page
    .getByRole("button", { name: "issue-labeled", exact: true })
    .click();
  await page
    .locator(".automation-pane")
    .getByRole("link", { name: /Smoke test work item/ })
    .click();
  await expect(page).toHaveURL(/\/threads\?item=\d+/);
  await page.getByRole("link", { name: "Back to Automations" }).click();
  await expect(page).toHaveURL(/\/automations$/);
  await expect(row(page, "issue-labeled")).toBeVisible();
});

test("details open where the Operator looks, and close to the same row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("./f/default/automations");
  const pane = page.locator(".automation-pane");
  const list = page.locator(".phone-item");
  const back = head(page).getByRole("link", { name: "Automations" });
  const name = list.last().locator(".phone-item-open");
  await expect(name).toBeVisible();
  const title = (await name.textContent()) ?? "";
  const closers: [string, () => Promise<unknown>][] = [
    ["the back link", () => back.click()],
    ["Escape", () => page.keyboard.press("Escape")],
    ["Back", () => page.goBack()],
    ["the navigation", () => nav(page, "Automations").click()],
  ];
  for (const [how, close] of closers) {
    await name.scrollIntoViewIfNeeded();
    const was = await scrollY(page);
    expect(was, how).toBeGreaterThan(100);
    await name.click();
    await expect(
      page.getByRole("heading", { level: 1, name: title, exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(list).toHaveCount(0);
    await close();
    await expect(pane, how).toHaveCount(0);
    await expect(page).toHaveURL(/\/f\/default\/automations$/);
    await expect(name, how).toBeFocused();
    await expect(name, how).toBeInViewport({ ratio: 1 });
    await expect.poll(() => scrollY(page), how).toBe(was);
  }

  // New automation, the same way.
  const add = page.getByRole("button", { name: "New automation" });
  for (const [how, close] of [
    ...closers,
    [
      "Cancel",
      () => page.getByRole("button", { name: "Cancel" }).click(),
    ] as (typeof closers)[number],
  ]) {
    await add.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "New automation" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(list).toHaveCount(0);
    await close();
    await expect(pane, how).toHaveCount(0);
    await expect(page).toHaveURL(/\/f\/default\/automations$/);
    await expect(add, how).toBeFocused();
  }

  // New work over the details keeps them and what is typed in them.
  await name.click();
  const text = pane.getByLabel(/^Instructions/);
  await text.fill("Not saved yet.");
  await page.getByRole("button", { name: "New work" }).click();
  const work = page.getByRole("dialog", { name: "New work" });
  await expect(work).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(work).toHaveCount(0);
  await expect(text).toHaveValue("Not saved yet.");
  await back.click();
  await expect(pane).toHaveCount(0);
  await expect(name).toBeFocused();
  await expect(page).toHaveURL(/\/f\/default\/automations$/);
});

test("details survive a turn past the breakpoint, and still close", async ({
  page,
}) => {
  await page.goto("./f/default/automations");
  await page
    .getByRole("button", { name: "issue-labeled", exact: true })
    .click();
  const pane = page.locator(".automation-pane");
  await expect(head(page)).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(page.getByRole("table")).toBeVisible();
  await expect(pane).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("table")).toHaveCount(0);
  await head(page).getByRole("link", { name: "Automations" }).click();
  await expect(pane).toHaveCount(0);
  // A reload with details open shows the list, and Back leaves the page.
  await page
    .getByRole("button", { name: "issue-labeled", exact: true })
    .click();
  await expect(pane).toBeVisible();
  await page.reload();
  await expect(row(page, "issue-labeled")).toBeVisible();
  await expect(pane).toHaveCount(0);
});

/** Nothing in a state moves by itself. */
const still60 = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.getAnimations().filter((animation) => {
          const { iterations } = animation.effect?.getTiming() ?? {};
          return animation.playState === "running" && iterations !== 1;
        }).length,
    ),
  ).toBe(0);

const PAGES = [
  {
    name: "Activity",
    url: "activity",
    api: "items",
    loading: "Loading activity…",
    title: "Activity unavailable",
    retry: "Try again",
  },
  {
    name: "Agents",
    url: "agents",
    api: "agents",
    loading: "Loading…",
    title: "Agents unavailable",
    retry: "Try again",
  },
  {
    name: "one agent",
    url: "agents/implement",
    api: "agents/implement",
    loading: "Loading…",
    title: "Agent unavailable",
    retry: "Try again",
  },
  {
    name: "Automations",
    url: "automations",
    api: "automations",
    loading: "Loading automations…",
    title: "Automations unavailable",
    retry: "Retry",
  },
];
for (const { name, url, api, loading, title, retry } of PAGES)
  test(`state: ${name} loads, fails, and tries again`, async ({ page }) => {
    await quiet(page);
    let release = () => {};
    let held = new Promise<void>((done) => {
      release = done;
    });
    let fails = true;
    await page.route(`**/api/f/default/${api}`, async (route) => {
      await held;
      if (fails)
        await route.fulfill({
          status: 500,
          json: { error: { code: "internal", message: "The disk is full" } },
        });
      else await route.continue();
    });
    await page.goto(`./f/default/${url}`);
    await expect(
      head(page).getByRole("status").filter({ hasText: loading }),
    ).toBeVisible();
    await expect(page.locator(".phone-skeleton")).toBeVisible();
    await expect(page.locator(".phone-skeleton")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await still60(page);
    await fits(page, `${name}, loading`);
    release();

    const failed = page.getByRole("alert", { name: title });
    await expect(failed).toBeVisible({ timeout: 25_000 });
    await expect(failed).toContainText("The disk is full");
    await expect(page.locator(".phone-skeleton")).toHaveCount(0);
    // The head does not say it a second time.
    await expect(page.getByText(title, { exact: true })).toHaveCount(1);
    await still60(page);
    await fits(page, `${name}, failed`);

    held = new Promise<void>((done) => {
      release = done;
    });
    fails = false;
    await failed.getByRole("button", { name: retry, exact: true }).click();
    await expect(
      failed.getByRole("button", { name: "Trying…" }),
    ).toBeDisabled();
    release();
    await expect(failed).toHaveCount(0);
    await expect(
      page.locator(".phone-item, .agent-prompt-input").first(),
    ).toBeVisible();
  });

test("state: an agent that is not there keeps the page's own words", async ({
  page,
}) => {
  await page.goto("./f/default/agents/nobody");
  await expect(page.getByRole("main")).toContainText(/not found/i);
  await expect(page.locator(".phone-state")).toHaveCount(0);
});

test("state: no work, no repository, no agents and no automations", async ({
  page,
}) => {
  const say = async (title: string, words: string, button: string) => {
    const state = page.getByRole("region", { name: title });
    await expect(state).toContainText(words);
    await expect(state.locator("a, button")).toHaveCount(1);
    // The head leaves its action to the state.
    await expect(head(page).getByText(button, { exact: true })).toHaveCount(0);
    await still60(page);
    await fits(page, title);
    return state.locator("a, button");
  };
  await still(page, { items: [] });
  await page.goto("./f/default/activity");
  await (
    await say(
      "No work yet",
      "Create work, label an issue factory:Nakara, or message the Telegram bot.",
      "New work",
    )
  ).click();
  await expect(page.getByRole("dialog", { name: "New work" })).toBeVisible();

  const status = await (await page.request.get("./api/status")).json();
  await page.route("**/api/status", (route) =>
    route.fulfill({
      json: {
        ...status,
        factories: status.factories.map((factory: { slug: string }) =>
          factory.slug === "default"
            ? { ...factory, repositories: 0 }
            : factory,
        ),
      },
    }),
  );
  const repository = [
    "Add a repository to start",
    "Nakara needs at least one repository in factory.yaml",
    "Add repository",
  ] as const;
  await page.goto("./f/default/activity");
  await say(...repository);
  await expect(page.getByRole("region", { name: "No work yet" })).toHaveCount(
    0,
  );
  // With items it stands above them.
  await still(page);
  await page.reload();
  await expect(page.locator(".phone-item").first()).toBeVisible();
  await (await say(...repository)).click();
  await expect(page).toHaveURL(/\/definition$/);

  await answer(page, "agents", []);
  await page.goto("./f/default/agents");
  await (
    await say("No agents", "A factory needs a foreman.", "New agent")
  ).click();
  await expect(page).toHaveURL(/\/agents\/new$/);

  await answer(page, "automations", []);
  await page.goto("./f/default/automations");
  await (
    await say(
      "No automations defined",
      "can create a work item here",
      "New automation",
    )
  ).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "New automation" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("button", { name: "New automation" }),
  ).toBeFocused();
});

test("state: a refresh that fails keeps the list, on all three pages", async ({
  page,
}) => {
  await quiet(page);
  for (const { url, api } of PAGES.filter(({ url }) => !url.includes("/"))) {
    await page.goto(`./f/default/${url}`);
    const rows = page.locator(".phone-item");
    await expect(rows.first()).toBeVisible();
    const count = await rows.count();
    let refused = false;
    await refuse(page, api);
    page.on("response", (response) => {
      refused ||=
        response.status() === 500 && response.url().endsWith(`/${api}`);
    });
    await asksAgain(page, () => refused);
    if (url === "automations") {
      // The one page that says so, with Retry, above its list.
      const stale = page.getByRole("alert").filter({ hasText: "Unable to" });
      await expect(stale).toBeVisible({ timeout: 25_000 });
      await expect(rows).toHaveCount(count);
      await fits(page, "Automations, stale");
      await page.unroute(`**/api/f/default/${api}`);
      await stale.getByRole("button", { name: "Retry" }).click();
      await expect(stale).toHaveCount(0);
    }
    await expect(rows).toHaveCount(count);
    await expect(page.locator(".phone-state")).toHaveCount(0);
  }
});

/** Three switches that are not saved: three toasts. */
async function threeToasts(page: Page) {
  await page.route("**/api/f/default/automations/*", (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "internal", message: "The disk is full" } },
    }),
  );
  await page.goto("./f/default/automations");
  const toggle = page.getByRole("switch", { name: "issue-labeled enabled" });
  for (const count of [1, 2, 3]) {
    await toggle.click();
    await expect(page.locator(".toast")).toHaveCount(count);
    await expect(toggle).toBeEnabled();
  }
}

test("phone stacking: the last row and the last button clear the dock, toasts and a changed inset", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await slowToasts(page);
  await page.setViewportSize({ width: 360, height: 640 });
  /** The foot of the page's last part, over what floats above the page. */
  const clear = (last: Locator) =>
    expect
      .poll(async () => {
        await page.evaluate(() => window.scrollTo(0, 1e6));
        return last.evaluate((element) => {
          const tops = [
            ".toast-viewport .toast",
            ".phone-save-bar",
            ".bottom-nav",
          ]
            .flatMap((s) => [...document.querySelectorAll(s)])
            .map((e) => e.getBoundingClientRect())
            .filter(({ height }) => height > 0)
            .map(({ top }) => top);
          return Math.min(...tops) - element.getBoundingClientRect().bottom;
        });
      })
      .toBeGreaterThanOrEqual(0);
  const walk = async () => {
    const lists: [string, string][] = [
      ["Activity", ".phone-body > :last-child"],
      ["Agents", ".phone-item"],
      ["Automations", ".phone-item"],
    ];
    for (const [name, last] of lists) {
      await nav(page, name).click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await clear(page.locator(last).last());
    }
    // The forms.
    await page.locator(".phone-item-open").last().click();
    await clear(page.getByRole("button", { name: "Delete", exact: true }));
    await nav(page, "Automations").click();
    await page.getByRole("button", { name: "New automation" }).click();
    await clear(page.getByRole("button", { name: "Create automation" }));
    await nav(page, "Agents").click();
    await page.getByRole("link", { name: "New agent" }).click();
    await clear(page.getByRole("button", { name: "Create agent" }));
    await nav(page, "Agents").click();
    await row(page, "implement").getByRole("link").click();
    await page.getByRole("tab", { name: "Settings" }).click();
    await clear(page.getByRole("button", { name: "Delete agent" }));
    await page.getByRole("textbox", { name: "Description" }).fill("Changed");
    await expect(page.locator(".phone-save-bar")).toBeVisible();
    await clear(page.getByRole("button", { name: "Delete agent" }));
  };
  await page.goto("./f/default/activity");
  await walk();
  // The browser folds its bar away while the page stands at its foot.
  const inset = await page.addStyleTag({
    content: ":root { --safe-bottom: 34px !important }",
  });
  await clear(page.getByRole("button", { name: "Delete agent" }));
  await walk();
  await inset.evaluate((style) => (style as Element).remove());
  await clear(page.getByRole("button", { name: "Delete agent" }));

  await threeToasts(page);
  await walk();
  await expect(page.locator(".toast")).toHaveCount(3);
  await page.addStyleTag({
    content: ":root { --safe-bottom: 34px !important }",
  });
  await clear(page.getByRole("button", { name: "Delete agent" }));
  await expect(page.locator(".toast")).toHaveCount(3);
});

/** Controls whose touch area is under 40 by 40px, or covered at its edges. */
const small = (page: Page) =>
  page.evaluate(() => {
    const failures: string[] = [];
    const controls = document.querySelectorAll<HTMLElement>(
      "main :is(a, button, summary, select, input, textarea, label:has(> input))",
    );
    for (const control of controls) {
      // A choice's label is the target, not the radio in it.
      if (
        !control.checkVisibility() ||
        control.matches(":disabled, [type=radio]")
      )
        continue;
      control.scrollIntoView({ block: "center" });
      const { left, right, top, bottom } = control.getBoundingClientRect();
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      const label = control.closest("label");
      const hits = (dx: number, dy: number) => {
        const hit = document.elementFromPoint(x + dx, y + dy);
        // A tap on a field's own label reaches the field too.
        return control.contains(hit) || hit?.closest("label") === (label ?? 0);
      };
      // How far a finger still hits it, both ways from its middle.
      const reach = (dx: number, dy: number) => {
        let far = 0;
        while (far < 40 && hits(dx * (far + 1), dy * (far + 1))) far += 1;
        return far;
      };
      const name = `${control.tagName} ${control.className} "${(control.getAttribute("aria-label") ?? control.textContent ?? "").slice(0, 30)}"`;
      const wide = reach(-1, 0) + reach(1, 0) + 1;
      const high = reach(0, -1) + reach(0, 1) + 1;
      // A pixel is lost where a box ends between two.
      if (!hits(0, 0) || wide < 39 || high < 39)
        failures.push(`${name}: ${wide} by ${high}px`);
      if (
        control.matches("input:not([type=checkbox]), textarea, select") &&
        Number.parseFloat(getComputedStyle(control).fontSize) < 16
      )
        failures.push(`${name}: its font is small`);
    }
    return failures;
  });

/** Every changed screen, for what must hold on each. */
async function screens(page: Page, check: (name: string) => Promise<void>) {
  await page.goto("./f/default/activity");
  await expect(page.locator(".phone-item").first()).toBeVisible();
  await check("Activity");
  await page.goto("./f/default/agents");
  await expect(page.locator(".phone-item").first()).toBeVisible();
  await check("Agents");
  await page.goto("./f/default/agents/implement");
  await expect(page.getByRole("textbox", { name: "Prompt" })).toBeVisible();
  for (const tab of ["Prompt", "Automations", "Runs", "Settings"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await check(`an agent's ${tab}`);
  }
  await page.getByRole("textbox", { name: "Description" }).fill("Changed");
  await page
    .getByRole("combobox", { name: "Spawnable by" })
    .selectOption("some");
  await check("an agent, unsaved");
  await page.goto("./f/default/agents/new");
  await expect(page.getByRole("textbox", { name: "Name" })).toBeVisible();
  await check("New agent");
  await page.goto("./f/default/automations");
  await expect(page.locator(".phone-item").first()).toBeVisible();
  await check("Automations");
  await page.getByRole("button", { name: "Nightly digest" }).click();
  await expect(page.locator(".automation-pane")).toBeVisible();
  await page.getByLabel(/^Instructions/).fill("Changed");
  await check("an automation");
  await page.goBack();
  await page.getByRole("button", { name: "New automation" }).click();
  await check("New automation");
}

test("every control of the pages is a finger wide, and no field zooms the page", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await still(page, FIGURES);
  await screens(page, async (name) => {
    expect(await small(page), name).toEqual([]);
  });
});

for (const colorScheme of ["light", "dark"] as const)
  test(`the pages have contrast in ${colorScheme}, their edges too`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme });
    await answer(page, "items", await longActivity(page));
    const edges: Record<string, string[]> = {
      Activity: [".phone-head-pill"],
      "an agent, unsaved": [".phone-page .input", ".phone-save-bar .ghost"],
      Automations: [
        ".automation-switch:checked",
        ".automation-switch:not(:checked)",
      ],
      "an automation": [
        '.kind-pill[aria-pressed="true"]',
        '.kind-pill[aria-pressed="false"]',
        ".phone-page .input",
      ],
    };
    await screens(page, async (name) => {
      expect(await lowContrastTexts(page, edges[name]), name).toEqual([]);
    });
    await refuse(page, "automations");
    await page.goto("./f/default/automations");
    await expect(page.locator(".phone-state")).toBeVisible({ timeout: 25_000 });
    expect(await lowContrastTexts(page)).toEqual([]);
    // The ring is violet on the sheet and white on the field.
    const ring = (selector: string) =>
      page.locator(selector).evaluate((element) => {
        (element as HTMLElement).focus();
        return getComputedStyle(element).outlineColor;
      });
    await page.goto("./f/default/agents/new");
    await page.keyboard.press("Tab");
    expect(await ring(".phone-head-label a")).toBe(
      await head(page).evaluate((e) => getComputedStyle(e).color),
    );
  });

test("a desktop keeps its page: no head, no history entry, rows open the item", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto("./f/default/automations");
  await expect(page.getByRole("table")).toBeVisible();
  await expect(head(page)).toHaveCount(0);
  await page.setViewportSize({ width: 899, height: 800 });
  await expect(head(page)).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("table")).toBeVisible();
  const at = () => page.evaluate(() => [history.length, location.href]);
  const before = await at();
  await page
    .getByRole("button", { name: "issue-labeled", exact: true })
    .click();
  await expect(page.locator(".automation-pane")).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  expect(await at()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(page.locator(".automation-pane")).toHaveCount(0);
  expect(await at()).toEqual(before);

  await page.goto("./f/default/activity");
  await page.getByRole("link", { name: "Smoke test work item" }).click();
  await expect(page).toHaveURL(/\/items\/\d+$/);
});
