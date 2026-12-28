// The phone layout (#43): navigation, every action and the widths. The
// Foreman's status card and what floats are in phone-status.spec.ts.
import { expect, type Page, test } from "@playwright/test";
import {
  ask,
  askInThread,
  backOf,
  channelPage,
  newItem,
  noSidewaysScroll,
  overlaps,
  PHONES,
  pick,
  stopAnswer,
} from "./phone.ts";
import { archivedTalk } from "./talks.ts";

// Each walks many screens.
test.describe.configure({ timeout: 60_000 });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const PAGES = ["Activity", "Agents", "Automations"];
const CONFIG = ["Blueprint", "Connectors", "Definition", "Lessons", "Settings"];

test("phone: the bar opens its three pages and counts what waits", async ({
  page,
}) => {
  await page.goto("./home");
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const [label, path] of [
    ["Needs you", "inbox"],
    ["Activity", "home/activity"],
    ["Home", "home"],
  ] as const) {
    const link = nav.getByRole("link", { name: label });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  }
  // Other tests change what waits meanwhile: ask until it holds.
  await expect(async () => {
    const { inbox } = await (await page.request.get("./api/status")).json();
    await expect(
      nav.getByRole("link", { name: "Needs you" }),
    ).toHaveAccessibleDescription(`${inbox} waiting`, { timeout: 500 });
  }).toPass();
  await page.getByRole("button", { name: "Search or jump to" }).click();
  const palette = page.getByRole("dialog", { name: "Search or jump to" });
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("phone: Home lists the channels, what waits, New work and the Operator", async ({
  page,
}) => {
  await page.goto("./home");
  const channels = page.getByRole("navigation", { name: "Factories" });
  for (const [name, path] of [
    ["all", "all"],
    ["harbor", "f/harbor/threads"],
  ] as const) {
    await channels
      .getByRole("link")
      .filter({ has: page.getByText(name, { exact: true }) })
      .click();
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(page.locator(".bottom-nav")).toHaveCount(0);
    await backOf(page).click();
    await expect(page).toHaveURL(/\/home$/);
  }
  await page.getByRole("link", { name: /waits? for you/ }).click();
  await expect(page).toHaveURL(/\/catch-up$/);
  await page.goBack();

  // New work takes no history entry: Back does not open it again.
  await page.getByRole("button", { name: "New work", exact: true }).click();
  const work = page.getByRole("dialog", { name: "New work" });
  await expect(work).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(work).toHaveCount(0);
  await expect(page).toHaveURL(/\/home$/);

  // The instance's own pages, its health and the theme.
  const me = page.getByRole("button", { name: /^You and settings/ });
  const sheet = page.getByRole("dialog", { name: "Operator" });
  await me.click();
  await expect(
    sheet.getByRole("region", { name: "System status" }),
  ).toContainText("Slots");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(me).toBeFocused();
  for (const [label, path] of [
    ["Runs", "runs"],
    ["Connectors", "home/connectors"],
    ["Settings", "settings"],
    ["Setup", "setup"],
  ] as const) {
    await me.click();
    await sheet.getByRole("link", { name: label }).first().click();
    await expect(page).toHaveURL(new RegExp(`/${path}$`));
    await expect(sheet).toHaveCount(0);
    await backOf(page).click();
    await expect(page).toHaveURL(/\/home$/);
  }
});

test("phone: Activity shows the runs of one factory or of all", async ({
  page,
}) => {
  await page.goto("./home/activity");
  const chips = page.getByRole("navigation", { name: "Filter by factory" });
  await expect(page.getByRole("list", { name: "Working now" })).toBeVisible();
  await chips.getByRole("link", { name: "#default" }).click();
  await expect(page).toHaveURL(/\/home\/activity\?factory=default$/);
  await page.getByRole("link", { name: /Work Items and outcomes/ }).click();
  await expect(page).toHaveURL(/\/f\/default\/activity$/);
  await backOf(page).click();
  await expect(page).toHaveURL(/\/home\/activity\?factory=default$/);
  await page.getByRole("link", { name: "Open Runs" }).click();
  await expect(page).toHaveURL(/\/runs\?factory=default$/);
});

test("phone: Back from a link goes up: a thread to its channel, a page to Home", async ({
  page,
}) => {
  const id = await archivedTalk(page, "harbor", "Opened from a link", false);
  await page.goto(`./f/harbor/threads?conversation=${id}`);
  await backOf(page).click();
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  await backOf(page).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("./f/harbor/agents");
  await backOf(page).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("phone: a run names its Work Item, and leads to it", async ({ page }) => {
  const { runs } = (await (await page.request.get("./api/runs")).json()) as {
    runs: { id: number; itemId: number | null; itemTitle: string }[];
  };
  const run = runs.find(({ itemId }) => itemId !== null);
  if (!run) throw new Error("The fixture has a run of a Work Item");
  await page.goto(`./runs/${run.id}`);
  await page
    .locator(".phone-header")
    .getByRole("link", { name: `#${run.itemId} ${run.itemTitle}` })
    .click();
  await expect(page).toHaveURL(new RegExp(`/items/${run.itemId}$`));
});

test("phone: a channel's details open every page, and filter the feed", async ({
  page,
}) => {
  await page.route("**/api/f/harbor/definition", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const problem = { file: "factory.yaml", message: "A problem", line: 1 };
    await route.fulfill({
      response,
      json: { ...json, warnings: [problem, problem] },
    });
  });
  await page.goto("./f/harbor/threads");
  const details = page.getByRole("dialog", { name: "# harbor" });
  await page.locator(".phone-channel").click();
  await expect(details.getByRole("link", { name: "Definition" })).toContainText(
    "2 problems",
  );
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  for (const label of [...PAGES, ...CONFIG]) {
    await channelPage(page, label);
    await expect(page).toHaveURL(
      new RegExp(`/f/harbor/${label.toLowerCase()}`),
    );
    await expect(details).toHaveCount(0);
    await backOf(page).click();
    await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  }
  // A filtered feed says so in the header.
  await page.locator(".phone-channel").click();
  await details.getByText("Archived", { exact: true }).click();
  await expect(details).toHaveCount(0);
  await expect(page.locator(".phone-channel")).toContainText(
    "Showing Archived only",
  );
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("phone: the thread menu renames, archives, deletes, searches and starts work", async ({
  page,
}) => {
  const old = "Tide notes for the menu";
  // In lighthouse: tests/threads-conversations.spec.ts counts what harbor has archived.
  const id = await archivedTalk(page, "lighthouse", old, false);
  await page.goto(`./f/lighthouse/threads?conversation=${id}`);
  const title = page.locator(".phone-thread-title");
  await expect(title).toHaveText(old);

  await pick(page, "Thread menu", "Rename");
  await page
    .getByRole("textbox", { name: "Conversation title" })
    .fill("Never saved");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(title).toHaveText(old);

  await pick(page, "Thread menu", "Rename");
  await page
    .getByRole("textbox", { name: "Conversation title" })
    .fill("Tide notes, saved");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(title).toHaveText("Tide notes, saved");
  await page.reload();
  await expect(title).toHaveText("Tide notes, saved");

  // Delete is offered only once it is archived.
  const menu = page.getByRole("button", { name: "Thread menu" });
  await menu.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename",
    "Archive",
    "Search",
    "New work",
  ]);
  await page.getByRole("menuitem", { name: "Archive" }).click();
  const archived = async () =>
    (await (await page.request.get(`./api/conversations/${id}`)).json())
      .conversation.archivedAt !== null;
  await expect.poll(archived).toBe(true);
  await page.reload();
  await pick(page, "Thread menu", "Unarchive");
  await expect.poll(archived).toBe(false);
  await pick(page, "Thread menu", "Archive");
  await expect.poll(archived).toBe(true);

  await pick(page, "Thread menu", "Search");
  const palette = page.getByRole("dialog", { name: "Search or jump to" });
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await pick(page, "Thread menu", "New work");
  await expect(page.getByRole("dialog", { name: /new work/i })).toBeVisible();
  await page.keyboard.press("Escape");

  await pick(page, "Thread menu", "Delete permanently");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Delete/ }).click();
  await expect(page).toHaveURL(/\/f\/lighthouse\/threads$/);
  expect((await page.request.get(`./api/conversations/${id}`)).status()).toBe(
    404,
  );
});

test("phone: a thread goes back, drafts a Work Item, sends a file and stops", async ({
  page,
}, testInfo) => {
  const id = await ask(page, "How is the tide?");
  await page.goto("./f/harbor/threads");
  await page.locator(`#conversation-${id}`).getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`conversation=${id}$`));
  await expect(page.locator(".phone-thread-title")).toBeVisible();
  // One header: neither the page's nor the navigation shows with a thread.
  await expect(page.locator(".phone-header:visible")).toHaveCount(1);
  await expect(page.locator(".bottom-nav")).toHaveCount(0);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  await expect(page.locator(".thread-panel")).toHaveCount(0);
  await page.goForward();

  // A file goes on, comes off, and goes along with a message.
  const send = page.getByRole("button", { name: "Send reply" });
  await expect(send).toBeDisabled({ timeout: 30_000 });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach images or files" }).click();
  const file = (name: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(name),
  });
  await (await chooser).setFiles([file("tide.log"), file("other.log")]);
  const chips = page.getByRole("list", { name: "Files to send" });
  await expect(chips.locator('[data-state="ready"]')).toHaveCount(2);
  await page.getByRole("button", { name: "Remove other.log" }).click();
  await expect(chips.getByRole("listitem")).toHaveCount(1);
  await page.getByLabel(/^Reply/).fill("[long] The log is attached.");
  await send.click();
  const sent = page.locator('[data-author="operator"]').last();
  await expect(sent).toContainText("The log is attached.");
  await expect(sent.getByRole("link", { name: /tide\.log/ })).toBeVisible();
  await expect(chips).toHaveCount(0);

  // The chip waits while the Foreman answers; Stop ends that.
  const chip = page.getByRole("button", {
    name: "Make a Work Item from this thread",
  });
  await expect(chip).toBeDisabled();
  await page.getByRole("button", { name: "Stop the answer" }).click();
  await expect(page.locator(".work-line")).toHaveCount(0);
  await expect(chip).toBeEnabled();
  await chip.click();
  await expect(page.locator('[data-author="operator"]').last()).toContainText(
    "/work",
  );

  // An offered Work Item is edited and created (the fixture's answer has one).
  const offered = (
    (await (
      await page.request.get("./api/f/default/conversations")
    ).json()) as {
      conversations: { id: number; title: string }[];
    }
  ).conversations.find((c) => /Imports keep failing/.test(c.title));
  if (!offered) throw new Error("The fixture has an offer");
  await page.goto(`./f/default/threads?conversation=${offered.id}`);
  await page
    .getByRole("article")
    .filter({ hasText: "The tide import drops a file" })
    .getByRole("button", { name: "Make it a Work Item" })
    .click();
  const draft = page.getByRole("form", { name: "Draft Work Item" });
  const name = `Tide work from a phone ${testInfo.project.name}`;
  await draft.getByLabel("Title").fill(name);
  await draft.getByRole("button", { name: "Create Work Item" }).click();
  await expect(page.getByText(new RegExp(`Created #\\d+ ${name}`))).toHaveCount(
    1,
  );
});

test("phone: the list's composer asks, and starts work with or without its dialog", async ({
  page,
}) => {
  await page.goto("./f/harbor/threads");
  const field = page.locator(".thread-composer-input");
  const dock = page.locator(".thread-composer-dock");
  // At rest it is one line: the choice of mode comes with the focus.
  await expect(page.locator(".composer-mode")).toBeHidden();
  const rest = (await dock.boundingBox())?.height ?? 0;
  await field.click();
  const mode = page.getByRole("radiogroup", { name: "Composer" });
  await expect(mode).toBeVisible();
  await mode.getByRole("radio", { name: "New work" }).click();
  await field.fill("Paint the harbor wall");
  await page.getByRole("button", { name: /Repository, Budget/ }).click();
  const dialog = page.getByRole("dialog", { name: /new work/i });
  await expect(dialog.getByRole("textbox", { name: /^Request/ })).toHaveValue(
    "Paint the harbor wall",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.goto("./f/default/threads");
  await field.click();
  await mode.getByRole("radio", { name: "New work" }).click();
  await field.fill("Started from a phone's composer");
  await page.getByRole("button", { name: "Start work item" }).click();
  await expect(page).toHaveURL(/item=\d+/);
  await expect(page.locator(".phone-thread-title")).toHaveText(
    "Started from a phone's composer",
  );

  await page.goto("./f/harbor/threads");
  await field.click();
  await field.fill(
    Array.from({ length: 30 }, (_, i) => `Line ${i}`).join("\n"),
  );
  // It grows with the text, up to a limit, and then scrolls.
  const tall = (await dock.boundingBox())?.height ?? 0;
  expect(tall).toBeGreaterThan(rest);
  expect(tall).toBeLessThan(844 / 2);
  expect(await field.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(
    true,
  );
  await field.fill("Is the quay free?");
  await page.getByRole("button", { name: "Ask the Foreman" }).click();
  await expect(page).toHaveURL(/conversation=\d+/);
  await expect(page.locator('[data-author="operator"]')).toContainText(
    "Is the quay free?",
  );
});

test("phone: a Work Item thread shows details, takes messages and answers, and cancels", async ({
  page,
}) => {
  const id = await newItem(page, "Phone thread to cancel");
  await page.goto(`./f/default/threads?item=${id}`);
  await expect(page.locator(".phone-thread-title")).toHaveText(
    "Phone thread to cancel",
  );
  await pick(page, "Thread menu", "Details");
  const details = page.getByRole("dialog", { name: "Details" });
  await expect(details).toContainText("Status");
  await details.getByRole("button", { name: "Close" }).click();
  await expect(details).toHaveCount(0);

  const field = page.getByLabel("Message the factory");
  await field.fill("Ask ");
  await page.getByRole("button", { name: "Mention an agent" }).click();
  const agents = page.getByRole("listbox", { name: "Agents" });
  await agents.getByRole("option").first().click();
  await expect(field).toHaveValue(/^Ask @\S+ $/);
  await field.fill("Please hurry, from a phone.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    page
      .locator('[data-author="operator"]')
      .filter({ hasText: "Please hurry, from a phone." }),
  ).toBeVisible();
  await expect(field).toHaveValue("");

  // Its own address is the same thread, and leads to its channel.
  await page.goto(`./items/${id}`);
  await expect(page.locator(".phone-thread-title")).toHaveText(
    "Phone thread to cancel",
  );
  await pick(page, "Thread menu", "Cancel");
  await page
    .getByRole("dialog", { name: `Cancel #${id}?` })
    .getByRole("button", { name: /^Cancel/ })
    .last()
    .click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`./api/items/${id}`)).json()).stage,
    )
    .toBe("cancelled");
});

/** The first Work Item of the default factory that waits for this. */
async function waitsFor(page: Page, kind: string) {
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: { id: number; needsYou: { kind: string } }[] };
  const item = items.find((i) => i.needsYou.kind === kind);
  if (!item) throw new Error(`The fixture has a ${kind}`);
  return item.id;
}

/** What the page posts, stopped here: other tests need what waits to wait. */
async function posts(page: Page) {
  const sent: { path: string; body: unknown }[] = [];
  await page.route(/\/api\/(approvals|items)\//, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    sent.push({
      path: new URL(request.url()).pathname.replace(/^.*\/api/, ""),
      body: request.postDataJSON(),
    });
    await route.fulfill({ json: { ok: true } });
  });
  return sent;
}

/** The thread's one text field, and Send as it is named now. */
async function write(page: Page, label: string, text: string, button: string) {
  const fields = page.locator("textarea:visible, input:visible");
  await expect(fields).toHaveCount(1);
  const field = page.getByLabel(label);
  await field.fill(text);
  await page.getByRole("button", { name: button, exact: true }).click();
  // Sent, the field may have another name.
  await expect(page.locator(".composer-input")).toHaveValue("");
}

test("phone: the one field answers a question, and a suggestion needs no typing", async ({
  page,
}) => {
  const id = await waitsFor(page, "question");
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    item.card.options = ["Re-run the review", "Go back"];
    await route.fulfill({ response, json: item });
  });
  const sent = await posts(page);
  await page.goto(`./items/${id}`);
  const ask = page.getByRole("region", { name: "Action" });
  await expect(ask).toContainText("The Foreman asks you");
  await write(page, "Your answer", "Neither of them", "Send answer");
  await ask.getByRole("button", { name: "Go back" }).click();
  await expect
    // A suggestion can be undone for 5 seconds before it is sent.
    .poll(() => sent.map(({ body }) => body), { timeout: 10_000 })
    .toEqual([
      { decision: "answer", answer: "Neither of them" },
      { decision: "answer", answer: "Go back" },
    ]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("phone: a reply never rejects a Spec, only Request changes does", async ({
  page,
}) => {
  const id = await waitsFor(page, "spec");
  const sent = await posts(page);
  await page.goto(`./items/${id}`);
  const ask = page.getByRole("region", { name: "Action" });
  await expect(ask.getByRole("link", { name: "Read the Spec" })).toBeVisible();
  await write(page, "Message the factory", "Looks fine", "Send message");
  await ask.getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByLabel("What should change")).toBeFocused();
  // Cancel makes the field a reply again, and keeps its text.
  await page.getByLabel("What should change").fill("Hold on");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("Message the factory")).toHaveValue("Hold on");
  await ask.getByRole("button", { name: "Request changes" }).click();
  await write(page, "What should change", "Cover weekends", "Send changes");
  // Sent, the field is for replies again.
  await expect(page.getByLabel("Message the factory")).toBeVisible();
  await ask.getByRole("button", { name: "Approve Spec" }).click();
  // Held for an Undo, it is not offered twice.
  await expect(
    ask.getByRole("button", { name: "Approve Spec" }),
  ).toBeDisabled();
  await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(3);
  expect(sent[0]).toEqual({
    path: `/items/${id}/messages`,
    body: { message: "Looks fine" },
  });
  expect(sent[1]?.body).toEqual({
    decision: "reject",
    answer: "Cover weekends",
  });
  expect(sent[1]?.path).toMatch(/^\/approvals\/\d+$/);
  expect(sent[2]?.body).toEqual({ decision: "approve", answer: "" });
});

test("phone: a Pull Request merges after a confirmation, or takes changes", async ({
  page,
}) => {
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: { id: number; title: string }[] };
  const id = items.find((i) => i.title === "Retry failed work items")?.id;
  const sent = await posts(page);
  await page.goto(`./items/${id}`);
  const ask = page.getByRole("region", { name: "Action" });
  for (const name of ["Open PR", "View diff"])
    await expect(ask.getByRole("link", { name })).toBeVisible();
  await write(page, "Message the factory", "Thank you", "Send message");
  await ask.getByRole("button", { name: "Request changes" }).click();
  await write(page, "What should change", "Rename the flag", "Send changes");
  await ask.getByRole("button", { name: "Merge PR #14" }).click();
  await page
    .getByRole("dialog", { name: "Merge PR #14?" })
    .getByRole("button", { name: "Merge PR #14" })
    .click();
  await expect.poll(() => sent.length).toBe(3);
  expect(sent.slice(0, 2).map(({ body }) => body)).toEqual([
    { message: "Thank you" },
    { message: "Changes requested on PR #14:\n\nRename the flag" },
  ]);
  expect(sent[2]?.path).toBe(`/items/${id}/merge`);
});

test("phone: what waits takes at most 45% of the screen, and its title over the keyboard", async ({
  page,
}) => {
  const id = await waitsFor(page, "question");
  await page.route(`**/api/items/${id}`, async (route) => {
    const response = await route.fetch();
    const item = await response.json();
    item.card.prompt = "A long question. ".repeat(200);
    item.card.options = Array.from({ length: 9 }, (_, i) => `Answer ${i}`);
    await route.fulfill({ response, json: item });
  });
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto(`./items/${id}`);
  const ask = page.getByRole("region", { name: "Action" });
  const height = async () => (await ask.boundingBox())?.height ?? 0;
  await expect(ask).toBeVisible();
  expect(await height()).toBeLessThanOrEqual(640 * 0.45 + 1);
  await ask.getByRole("button", { name: "Answer 8" }).scrollIntoViewIfNeeded();
  await expect(ask.getByRole("button", { name: "Answer 8" })).toBeInViewport();
  await page.getByLabel("Your answer").focus();
  await page.setViewportSize({ width: 360, height: 340 });
  await expect(page.locator(":root[data-keyboard]")).toHaveCount(1);
  await expect(ask.getByRole("heading")).toBeVisible();
  await expect(ask.getByRole("button")).toHaveCount(0);
  expect(
    await overlaps(page, [".phone-header", ".item-panel-scroll", ".composer"]),
  ).toEqual([]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("phone: Back of a Work Item's link leads to its channel, and a draft outlives a turn", async ({
  page,
}) => {
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: { id: number; title: string }[] };
  const id = items.find((i) => i.title === "Smoke run A")?.id;
  await page.goto(`./items/${id}`);
  await page.getByLabel("Message the factory").fill("Half a thou");
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(
    page.getByRole("complementary", { name: "Properties" }),
  ).toBeVisible();
  await expect(page.getByLabel("Message the factory")).toHaveValue(
    "Half a thou",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel("Message the factory")).toHaveValue(
    "Half a thou",
  );
  await expect(backOf(page)).toHaveAttribute("href", /\/f\/default\/threads$/);
  // One that is not there still has a way back.
  await page.goto("./items/999999");
  await expect(backOf(page)).toBeVisible();
});

test("phone: a run is one line, and opens to its log", async ({ page }) => {
  const { items } = (await (
    await page.request.get("./api/f/default/items")
  ).json()) as { items: { id: number; title: string }[] };
  const id = items.find((i) => /^Support month/.test(i.title))?.id;
  await page.goto(`./items/${id}`);
  const run = page.locator(".run-line").first();
  const line = run.getByRole("button", { name: /^Run succeeded · .*\$0\.48/ });
  await expect(run.getByRole("link")).toHaveCount(0);
  await line.click();
  await expect(run).toContainText("triage · claude opus");
  await run.getByRole("link", { name: "Open run" }).click();
  await expect(page).toHaveURL(/\/runs\/\d+$/);
});

test("phone: a thread tells of the health while something is wrong", async ({
  page,
}) => {
  // As here: Lighthouse has no valid definition.
  const id = await archivedTalk(page, "harbor", "Health in a thread", false);
  await page.goto(`./f/harbor/threads?conversation=${id}`);
  const button = page.getByRole("button", { name: /^System status/ });
  const panel = page.getByRole("region", { name: "System status" });
  await button.click();
  await expect(panel).toContainText("Slots");
  const box = await panel.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  await button.click();
  await expect(panel).toBeHidden();
});

test("phone: a Home thread goes back, sends with and without a file, and stops", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const id = await archivedTalk(page, null, "Home talk from a phone", false);
  await page.goto("./all");
  await page.locator(`#conversation-${id}`).getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/all\\?conversation=${id}$`));
  await expect(page.locator(".phone-thread-title")).toHaveText(
    "Home talk from a phone",
  );
  await expect(page.locator(".phone-header:visible")).toHaveCount(1);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/all$/);
  await expect(page.locator(".thread-panel")).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Ask in Home" }),
  ).toBeVisible();
  await page.goForward();

  // Whether a file reached the server with the message, and what stopped.
  const messages = async () =>
    (
      (await (await page.request.get(`./api/conversations/${id}`)).json()) as {
        messages: {
          author: string;
          body: string;
          meta: { stopped?: boolean } | null;
        }[];
      }
    ).messages;
  const field = page.getByLabel("Reply in Home");
  const send = page.getByRole("button", { name: "Send reply" });
  await expect(send).toBeDisabled();
  await field.fill("@harbor [long] Tell me everything.");
  await send.click();
  await expect(page.locator('[data-author="operator"]').last()).toContainText(
    "Tell me everything.",
  );
  await expect(field).toHaveValue("");
  const card = page.locator(".work-line");
  await expect(card).toContainText("Foreman of #harbor");
  await expect(card).toContainText("Writing the answer", { timeout: 15_000 });
  await page.getByRole("button", { name: "Stop the answer" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('[data-author="foreman"]').last()).toContainText(
    "Stopped by you",
  );
  expect((await messages()).at(-1)?.meta?.stopped).toBe(true);

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach images or files" }).click();
  const file = (name: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(name),
  });
  await (await chooser).setFiles([file("quay.log"), file("wrong.log")]);
  const chips = page.getByRole("list", { name: "Files to send" });
  await expect(chips.locator('[data-state="ready"]')).toHaveCount(2);
  await page.getByRole("button", { name: "Remove wrong.log" }).click();
  await expect(chips.getByRole("listitem")).toHaveCount(1);
  await field.fill("@harbor [say] The quay log is in.");
  await send.click();
  await expect(chips).toHaveCount(0);
  await page.reload();
  const sent = page.locator('[data-author="operator"]').last();
  await expect(sent).toContainText("The quay log is in.");
  await expect(sent.getByRole("link", { name: /quay\.log/ })).toBeVisible();
  await expect(sent).not.toContainText("wrong.log");
  await expect(page.locator('[data-author="foreman"]').last()).toContainText(
    "The quay log is in.",
    { timeout: 15_000 },
  );
});

for (const viewport of PHONES)
  test(`phone: no page scrolls sideways, and the bar's labels are complete, at ${viewport.width}px`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const word = "unbroken".repeat(15);
    const path = `src/${"a-long-directory/".repeat(9)}file.ts`;
    const wide = `| ${Array.from({ length: 12 }, (_, i) => `Column ${i}`).join(" | ")} |`;
    const table = `${wide}\n|${" --- |".repeat(12)}\n${wide}`;
    const long = `[say] ${word}\n\n\`${path}\`\n\n\`\`\`\n${path}${path}\n\`\`\`\n\n${table}`;
    const talk = await ask(page, long);
    // At Home the message names who answers.
    const started = await page.request.post("./api/conversations", {
      data: { message: `@harbor ${long}` },
    });
    const home = ((await started.json()).conversation as { id: number }).id;
    // The longest title the server takes.
    const title = `${"A very long title ".repeat(4)}${"x".repeat(48)}`;
    for (const id of [talk, home]) {
      const renamed = await page.request.patch(`./api/conversations/${id}`, {
        data: { title },
      });
      expect(renamed.ok()).toBe(true);
    }
    const item = await newItem(
      page,
      `${"A long Work Item ".repeat(5)}${word}`.slice(0, 200),
    );
    const told = await page.request.post(`./api/items/${item}/messages`, {
      data: { message: `${word} ${path}` },
    });
    expect(told.ok()).toBe(true);
    // The seeded factories have short names: every answer that names harbor
    // carries a long one, as a rename would.
    const paths = [
      "f/harbor/threads",
      `f/harbor/threads?conversation=${talk}`,
      "f/default/threads",
      `f/default/threads?item=${item}`,
      "home",
      "home/activity",
      "inbox",
      "all",
      `all?conversation=${home}`,
      ...[...PAGES, ...CONFIG].map((p) => `f/default/${p.toLowerCase()}`),
    ];
    for (const path of paths) {
      await test.step(`${viewport.width}px ${path}`, async () => {
        await page.goto(`./${path}`);
        await expect(page.locator("main")).toBeVisible();
        const name = page.locator(".phone-title .truncate");
        if (path.includes("conversation=")) {
          // The answer's table and code, not only the question's.
          await expect(
            page.locator('[data-author="foreman"] table'),
          ).toBeVisible({ timeout: 15_000 });
          await expect(page.locator(".phone-thread-title")).toHaveText(title);
        } else if (path.endsWith("/threads"))
          await name.evaluate((e) => {
            e.textContent = "a-factory-with-a-very-long-name".repeat(3);
          });
        await expect(
          page.getByRole("status").filter({ hasText: /^Loading/ }),
        ).toHaveCount(0);
        // What is long has arrived: a page still empty scrolls nowhere.
        const feed = path === "all" || path.endsWith("/threads");
        if (feed)
          await expect(page.locator(".thread-post").first()).toBeVisible();
        if (path.includes("item="))
          await expect(
            page.locator('[data-author="operator"]').filter({ hasText: word }),
          ).toBeVisible();
        await noSidewaysScroll(page);
        expect(
          await overlaps(page, [".phone-channel", ".phone-waiting"]),
        ).toEqual([]);
        const cut = await page
          .locator(".bottom-nav-label")
          .evaluateAll((labels) =>
            labels
              .filter((l) => l.scrollWidth > l.clientWidth)
              .map((l) => l.textContent),
          );
        expect(cut).toEqual([]);
      });
    }
  });

test("phone: the keyboard hides the bar, and the composer meets it", async ({
  page,
}) => {
  await page.goto("./inbox");
  await expect(page.locator(".bottom-nav")).toBeVisible();
  await page.goto("./f/harbor/threads");
  await expect(page.locator(".bottom-nav")).toHaveCount(0);
  await page.locator(".thread-composer-input").click();
  await page.setViewportSize({ width: 390, height: 544 });
  const dock = page.locator(".thread-composer-dock");
  const foot = () => dock.evaluate((e) => e.getBoundingClientRect().bottom);
  await expect.poll(foot).toBeCloseTo(544, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(foot).toBeCloseTo(844, 0);
});

test("phone: turned with the keyboard open, the composer still meets it", async ({
  page,
}) => {
  await page.goto("./f/harbor/threads");
  const keyboard = page.locator(":root[data-keyboard]");
  const field = page.locator(".thread-composer-input");
  const foot = () =>
    page
      .locator(".thread-composer-dock")
      .evaluate((e) => Math.round(e.getBoundingClientRect().bottom));
  await field.focus();
  await page.setViewportSize({ width: 390, height: 544 });
  await expect(keyboard).toHaveCount(1);
  // On its side, its keyboard still open: no taller height was seen there.
  await page.setViewportSize({ width: 844, height: 200 });
  await expect.poll(foot).toBe(200);
  await expect(keyboard).toHaveCount(1);
  await field.fill("Typed on its side");
  const send = page.getByRole("button", { name: "Ask the Foreman" });
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(await overlaps(page, [".phone-header", ".thread-composer"])).toEqual(
    [],
  );
  // The keyboard closes, and opens again.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(keyboard).toHaveCount(0);
  await page.setViewportSize({ width: 844, height: 200 });
  await expect(keyboard).toHaveCount(1);
  // Upright again, with the keyboard, and then without.
  await page.setViewportSize({ width: 390, height: 544 });
  await expect.poll(foot).toBe(544);
  await expect(keyboard).toHaveCount(1);
  await field.blur();
  await expect(keyboard).toHaveCount(0);

  // The same in a thread at work: Stop stays in reach.
  await page.setViewportSize({ width: 390, height: 844 });
  await askInThread(page, "[slow] Work while the phone turns");
  await expect(page.locator(".work-line")).toBeVisible();
  await page.getByLabel(/^Reply/).focus();
  await page.setViewportSize({ width: 390, height: 544 });
  await expect(page.locator(":root[data-keyboard]")).toHaveCount(1);
  await page.setViewportSize({ width: 844, height: 200 });
  const stop = page.getByRole("button", { name: "Stop the answer" });
  await expect(stop).toBeInViewport({ ratio: 1 });
  expect(
    await overlaps(page, [
      ".phone-header",
      ".work-line",
      ".conversation-reply",
    ]),
  ).toEqual([]);
  await stop.click();
  await expect(page.locator(".work-line")).toHaveCount(0);
});

test("phone: the layout starts below 900px", async ({ page }) => {
  const parts = [".work-line", ".phone-thread-header"];
  await page.setViewportSize({ width: 899, height: 800 });
  await askInThread(page, "[slow] Which layout is this?");
  for (const part of parts) await expect(page.locator(part)).toHaveCount(1);
  const thread = page.url();
  await page.setViewportSize({ width: 900, height: 800 });
  for (const part of [...parts, ".phone-header"])
    await expect(page.locator(part)).toHaveCount(0);
  await page.goto("./f/harbor/threads");
  await expect(
    page.getByRole("tablist", { name: "Factory pages" }),
  ).toBeVisible();
  await expect(page.locator(".bottom-nav, .phone-header")).toHaveCount(0);
  await page.setViewportSize({ width: 899, height: 800 });
  await expect(page.locator(".phone-header")).toHaveCount(1);
  await page.goto(thread);
  await stopAnswer(page);
});

/** A token as the browser computes it: backgrounds are compared with this. */
const colour = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("i");
    probe.style.background = `var(${name})`;
    document.body.append(probe);
    const { backgroundColor } = getComputedStyle(probe);
    probe.remove();
    return backgroundColor;
  }, token);

test("phone: solid amber marks only what waits on the Operator", async ({
  page,
}) => {
  // In harbor: tests/threads-conversations.spec.ts counts the default feed.
  const talk = await archivedTalk(page, "harbor", "No amber here", false);
  const seen: string[] = [];
  for (const path of [
    "home",
    "home/activity",
    "f/default/threads",
    `f/harbor/threads?conversation=${talk}`,
    "f/default/activity",
    "f/default/agents",
    "f/default/automations",
  ]) {
    await page.goto(`./${path}`);
    await expect(
      page.locator(".phone-header:visible, .phone-large:visible"),
    ).toBeVisible();
    if (path === "home")
      await expect(page.locator(".phone-count").first()).toBeVisible();
    if (path === "f/default/threads")
      await expect(page.locator(".phone-waiting")).toBeVisible();
    const amber = [await colour(page, "--color-attn-dot")];
    const places = await page.evaluate(
      (fills) =>
        [...document.querySelectorAll("body *")]
          .filter(
            (e) =>
              e.getClientRects().length > 0 &&
              fills.includes(getComputedStyle(e).backgroundColor),
          )
          .map((e) => {
            const place = e.closest(
              ".phone-waiting, .phone-count, .bottom-nav-count",
            );
            return place?.classList[0] ?? `not allowed: ${e.className}`;
          }),
      amber,
    );
    seen.push(...places);
  }
  for (const place of ["phone-waiting", "phone-count", "bottom-nav-count"])
    expect(seen).toContain(place);
  expect(seen.filter((place) => place.startsWith("not allowed"))).toEqual([]);
});

test("phone: Send alone is violet, only with text", async ({ page }) => {
  await page.goto("./f/harbor/threads");
  const dock = page.locator(".thread-composer-dock");
  await expect(dock).toBeVisible();
  const violet = await colour(page, "--color-accent-btn");
  /** The names of the dock's buttons that stand filled in a colour. */
  const filled = (foot: string, fill: string) =>
    page
      .locator(`${foot} button:visible`)
      .evaluateAll(
        (buttons, wanted) =>
          buttons
            .filter((b) => getComputedStyle(b).backgroundColor === wanted)
            .map((b) => b.getAttribute("aria-label") ?? b.textContent),
        fill,
      );
  expect(await filled(".thread-composer-dock", violet)).toEqual([]);
  await page.locator(".thread-composer-input").fill("[slow] What is violet?");
  await expect
    .poll(() => filled(".thread-composer-dock", violet))
    .toEqual(["Ask the Foreman"]);
  await page.getByRole("button", { name: "Ask the Foreman" }).click();
  await expect(
    page.getByRole("button", { name: "Stop the answer" }),
  ).toBeVisible();
  expect(await filled(".thread-foot", violet)).toEqual([]);
  await stopAnswer(page);
});
