import { expect, test } from "@playwright/test";

type Item = {
  id: number;
  title: string;
  stage: string;
  needsYou: { kind: string; label: string | null };
  // running: a run is running or queued; queued: none of them is running yet.
  agent: { running: boolean; queued: boolean };
};

test("work item header: meta, status, facts and stage steps in each state", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: Item[] };
  const find = (test: (item: Item) => boolean, what: string) => {
    const item = items.find(test);
    if (!item) throw new Error(`The fixture has ${what}`);
    return item;
  };
  const states = [
    {
      name: "waiting",
      item: find((i) => i.needsYou.kind === "spec", "a spec to approve"),
      pill: "Needs you",
      step: "Planning",
    },
    {
      name: "active",
      item: find(
        (i) =>
          i.needsYou.kind === "none" &&
          i.agent.running &&
          !i.agent.queued &&
          i.stage === "building",
        "a building item with a live run",
      ),
      pill: "Building",
      step: "Building",
      live: true,
    },
    {
      name: "paused",
      item: find((i) => i.needsYou.kind === "failed", "a paused item"),
      step: "Building",
    },
    {
      name: "handoff",
      item: find((i) => i.title === "Retry failed work items", "a handoff"),
      pill: "Needs you",
      step: "Handoff",
    },
    {
      name: "complete",
      item: find((i) => i.stage === "complete", "a complete item"),
      pill: "Complete",
      step: "Complete",
    },
    {
      name: "cancelled",
      item: find((i) => i.stage === "cancelled", "a cancelled item"),
      pill: "Cancelled",
      step: "Cancelled",
    },
    {
      // Its run waits for a slot: the same stage as "active", without the dot.
      name: "queued",
      item: find(
        (i) =>
          i.needsYou.kind === "none" &&
          i.agent.queued &&
          i.stage === "building",
        "a building item with only a queued run",
      ),
      pill: "Building",
      step: "Building",
    },
  ];

  await page.setViewportSize({ width: 1440, height: 900 });
  for (const { name, item, pill, step, live } of states) {
    await page.goto(`./items/${item.id}`);
    const header = page.locator(".thread-header");
    await expect(
      header.getByRole("heading", { level: 1, name: item.title, exact: true }),
    ).toBeVisible();
    // Meta row: the factory, the number in mono and the status pill.
    const meta = header.locator(".thread-header-meta");
    await expect(meta.getByRole("link", { name: "#default" })).toHaveAttribute(
      "href",
      /\/f\/default\/threads$/,
    );
    await expect(meta).toContainText(`#${item.id}`);
    const status = meta.locator(".status-pill");
    await expect(status).toContainText(pill ?? (item.needsYou.label as string));
    if (name === "paused") await expect(status).toHaveClass(/status-paused/);
    await expect(status.locator(".live-dot")).toHaveCount(live ? 1 : 0);
    // Facts: the budget and who asked, by which intake.
    const facts = header.getByRole("list", { name: "Facts" });
    await expect(facts).toContainText(/\$\d+\.\d\d of \$\d+\.\d\d/);
    await expect(facts).toContainText(" · ");
    // Seven steps, named by the current stage.
    const steps = header.getByRole("list", { name: /^Stage: / });
    await expect(steps).toHaveAttribute(
      "aria-label",
      new RegExp(`^Stage: ${step}, step \\d of 7$`),
    );
    await expect(steps.getByRole("listitem")).toHaveCount(7);
    await expect(steps.locator('[aria-current="step"]')).toHaveText(step);
    await header.screenshot({
      path: testInfo.outputPath(`header-${name}.png`),
    });
  }

  // The handoff item's facts: its open PR and the repo in the meta row.
  const handoff = states[3]?.item.id;
  await page.goto(`./items/${handoff}`);
  const header = page.locator(".thread-header");
  await expect(header.getByRole("link", { name: "PR #14" })).toBeVisible();
  await expect(header.getByRole("list", { name: "Facts" })).toContainText(
    "PR #14 open",
  );
  await expect(header.locator(".thread-header-meta")).toContainText(
    "acme/widgets",
  );
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await header.screenshot({ path: testInfo.outputPath("header-dark.png") });

  // On a phone: the title and Budget in its header, then the stage and the PR.
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = page.locator(".phone-thread-header");
  await expect(phone.getByRole("heading")).toHaveText(
    "Retry failed work items",
  );
  await expect(phone).toContainText(/#default · \$\d+\.\d\d of \$\d+\.\d\d/);
  const facts = page.getByRole("list", { name: "Facts" });
  await expect(facts.getByRole("listitem")).toHaveText([
    "Handoff, 6 of 7",
    "PR #14 open",
  ]);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("header-390-dark.png") });
  // The theme switch is with the Operator, on a phone's Home.
  const item = page.url();
  await page.goto("./home");
  await page.getByRole("button", { name: /^You and settings/ }).click();
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await page.goto(item);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.screenshot({ path: testInfo.outputPath("header-390.png") });
  expect(errors).toEqual([]);
});
