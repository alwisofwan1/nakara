import { expect, type Page, test } from "./base-path.ts";
import { loadHistory } from "./feed.ts";
import { archivedTalk } from "./talks.ts";

/** What a delete's preview shows of a Conversation, and a delete sends back (#237). */
interface SeenConversation {
  id: number;
  lastMessageId: number;
  archivedAt: string;
}

const THEME_KEY = "nakara:theme";

type Summary = { id: number; title: string; replyCount: number };

test("Threads: Ask the Foreman by default, a Conversation post, its panel and a live answer", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./f/default/threads");

  // The composer opens on Ask, with its own placeholder and hint.
  const mode = page.getByRole("radiogroup", { name: "Composer" });
  await expect(
    mode.getByRole("radio", { name: "Ask the Foreman" }),
  ).toBeChecked();
  const composer = page.getByLabel("Ask the Foreman of #default");
  await expect(composer).toHaveAttribute(
    "placeholder",
    "Ask the Foreman of #default, brainstorm, or /report…",
  );
  await expect(page.locator(".thread-composer-hint")).toHaveText(
    "Starts a conversation · read-only · Enter to send",
  );
  // The arrow keys move the choice, as in any radio group.
  await mode.getByRole("radio", { name: "Ask the Foreman" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(mode.getByRole("radio", { name: "New work" })).toBeFocused();
  await expect(page.locator(".thread-composer-hint")).toHaveText(
    "Starts a Work Item · Enter to start",
  );
  await expect(page.getByLabel("New work for #default")).toHaveAttribute(
    "placeholder",
    "Describe new work for #default…",
  );
  await page.keyboard.press("ArrowLeft");

  // The seeded Conversation is a post beside the work items, on an older
  // page once other tests have added posts (#234).
  await loadHistory(page);
  const seeded = page.locator(".thread-post-conversation", {
    hasText: "What is blocked right now?",
  });
  // Read-only is said once, in the thread header, not on every row (#183).
  await expect(seeded).not.toContainText("read-only");
  await expect(seeded).toContainText("1 reply");
  await expect(seeded).toContainText("Foreman of #default");

  // The filter shows one kind at a time, each with its count.
  // Done Work Items count in the filter but sit collapsed by day (#183).
  const counts = async () => {
    const all = (await (await page.request.get("./api/f/default/items")).json())
      .items as { group: string; needsYou: { kind: string } }[];
    const totals = (
      await (await page.request.get("./api/f/default/timeline")).json()
    ).totals as { items: number; conversations: number };
    const talks = totals.conversations;
    return {
      items: totals.items,
      // Posts in the timeline: open, not pinned in Needs you (#230).
      open: all.filter(
        (item) => item.group !== "complete" && item.needsYou.kind === "none",
      ).length,
      talks,
    };
  };
  const { items, open, talks } = await counts();
  const filter = page.getByRole("radiogroup", { name: "Show" });
  await expect(
    filter.getByRole("radio", { name: `All, ${items + talks}` }),
  ).toBeChecked();
  await filter.getByRole("radio", { name: `Conversations, ${talks}` }).click();
  await expect(page.locator(".thread-post")).toHaveCount(talks);
  await expect(page.locator(".thread-post-conversation")).toHaveCount(talks);
  await filter.getByRole("radio", { name: `Work Items, ${items}` }).click();
  await expect(page.locator(".thread-post")).toHaveCount(open);
  await expect(page.locator(".thread-post-conversation")).toHaveCount(0);
  await filter.getByRole("radio", { name: /^All/ }).click();
  await expect(page.locator(".thread-post")).toHaveCount(open + talks);

  // Asking starts a Conversation, opens it, and the answer arrives live.
  let loads = 0;
  page.on("load", () => {
    loads++;
  });
  const question = `Which work is open? (${testInfo.project.name})`;
  await composer.fill(question);
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/f\/default\/threads\?conversation=\d+$/);
  const id = Number(new URL(page.url()).searchParams.get("conversation"));
  await expect(composer).toHaveValue("");
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  await expect(panel).toContainText("#default · conversation with the Foreman");
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText(question);
  await expect(panel.getByRole("list", { name: "About" })).toContainText(
    "Read-only",
  );
  await expect(panel.getByRole("list", { name: "About" })).toContainText(
    /\$\d+\.\d{2}.* today/,
  );
  await expect(panel.getByText("Foreman is thinking")).toBeVisible();
  const answer = panel
    .getByRole("list", { name: "Messages" })
    .getByRole("article")
    .filter({ hasText: "Two work items are open" });
  await expect(answer).toBeVisible({ timeout: 10_000 });
  await expect(answer.locator("strong")).toHaveText("none");
  await expect(answer.getByRole("list", { name: "Tools used" })).toContainText(
    "read ×3",
  );
  await expect(answer.getByRole("list", { name: "Tools used" })).toContainText(
    "list work items",
  );
  await expect(panel.getByText("Foreman is thinking")).toHaveCount(0);
  expect(loads).toBe(0);
  const post = page.locator(`#conversation-${id}`);
  await expect(post).toContainText(question);
  await expect(post).toContainText("1 reply");
  await expect(post.getByRole("link", { name: question })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.screenshot({
    path: testInfo.outputPath("threads-conversation.png"),
  });

  // A reply asks again, and its answer arrives too.
  const reply = panel.getByLabel("Reply to the Foreman of #default");
  await reply.fill("And which is oldest?");
  await reply.press("Enter");
  await expect(reply).toHaveValue("");
  await expect(
    panel
      .getByRole("list", { name: "Messages" })
      .getByRole("article")
      .filter({ hasText: "And which is oldest?" }),
  ).toBeVisible();
  await expect(
    panel
      .getByRole("list", { name: "Messages" })
      .getByRole("article")
      .filter({ hasText: "Two work items are open" }),
  ).toHaveCount(2, { timeout: 10_000 });
  const detail = await (
    await page.request.get(`./api/conversations/${id}`)
  ).json();
  expect(detail.messages.map((m: { author: string }) => m.author)).toEqual([
    "operator",
    "foreman",
    "operator",
    "foreman",
  ]);

  // Dark theme.
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    path: testInfo.outputPath("threads-conversation-dark.png"),
  });
  await page.getByRole("button", { name: "Switch to light theme" }).click();

  // Closing returns focus to the post.
  await panel.getByRole("link", { name: "Close thread" }).click();
  await expect(panel).toHaveCount(0);
  await expect(post.getByRole("link", { name: question })).toBeFocused();

  // On a phone: the feed, or the Conversation with a way back, nothing sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`./f/default/threads?conversation=${id}`);
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText(question);
  await expect(page.locator(".thread-column")).toBeHidden();
  await expect(
    panel.getByLabel("Reply to the Foreman of #default"),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("threads-conversation-390.png"),
    fullPage: true,
  });
  // Dark, as the theme switch stores it.
  await page.evaluate((key) => localStorage.setItem(key, "dark"), THEME_KEY);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(panel.getByRole("heading", { level: 1 })).toHaveText(question);
  await page.screenshot({
    path: testInfo.outputPath("threads-conversation-390-dark.png"),
    fullPage: true,
  });
  await page.evaluate((key) => localStorage.removeItem(key), THEME_KEY);
  await panel.getByRole("link", { name: "Back", exact: true }).click();
  await expect(post).toBeVisible();
  // One line at rest: the choice of mode comes with the focus (#43).
  await composer.click();
  await expect(
    page.getByRole("radiogroup", { name: "Composer" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test("Archive takes a Conversation out of the feed; Archived, ⌘K and Unarchive bring it back (#183)", async ({
  page,
}, testInfo) => {
  const title = `Archive me (${testInfo.project.name})`;
  const started = await (
    await page.request.post("./api/f/default/conversations", {
      data: { message: title },
    })
  ).json();
  const id = started.conversation.id as number;
  await page.goto(`./f/default/threads?conversation=${id}`);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const post = page.locator(`#conversation-${id}`);
  await expect(post).toBeVisible();

  await panel.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(panel.getByRole("list", { name: "About" })).toContainText(
    "Archived",
  );
  await expect(post).toHaveCount(0);
  // The Archived filter lists it.
  const filter = page.getByRole("radiogroup", { name: "Show" });
  await filter.getByRole("radio", { name: /^Archived/ }).click();
  await expect(
    page.getByRole("region", { name: "Archived" }).locator(post),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("threads-archived.png") });

  // ⌘K finds it by title, archived, and opens it.
  await panel.getByRole("link", { name: "Close thread" }).click();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog");
  await palette.getByRole("combobox").fill("Archive me");
  const hit = palette.getByRole("option", {
    name: new RegExp(title.replace(/[()]/g, "\\$&")),
  });
  await expect(hit).toContainText("Archived");
  await hit.click();
  await expect(page).toHaveURL(
    new RegExp(`/f/default/threads\\?conversation=${id}$`),
  );

  // Unarchive brings it back to the feed.
  await panel.getByRole("button", { name: "Unarchive" }).click();
  await expect(panel.getByRole("list", { name: "About" })).not.toContainText(
    "Archived",
  );
  await filter.getByRole("radio", { name: /^All/ }).click();
  await expect(post).toBeVisible();
});

test("an answer arrives unread: a bold row with a dot and 1 new, a bold factory, then a New line that opening reads (#183)", async ({
  page,
}, testInfo) => {
  const title = `Unread answer (${testInfo.project.name})`;
  const started = await (
    await page.request.post("./api/f/default/conversations", {
      data: { message: title },
    })
  ).json();
  const id = started.conversation.id as number;
  // The fake Foreman answers on its own; wait for the stored answer.
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`./api/conversations/${id}`)).json())
          .messages.length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(1);

  await page.goto("./f/default/threads");
  const post = page.locator(`#conversation-${id}`);
  await expect(post).toHaveAttribute("data-unread");
  await expect(post.getByRole("img", { name: "Unread" })).toBeVisible();
  await expect(post.getByRole("list", { name: "Status" })).toContainText(
    "1 new",
  );
  await expect(
    page.getByRole("link", { name: "default", exact: true }),
  ).toHaveAttribute("data-unread");
  await page.screenshot({ path: testInfo.outputPath("threads-unread.png") });

  // Opening it shows the New line above the answer, and reads it.
  await post.getByRole("link", { name: title }).click();
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const line = panel.locator(".conversation-new-line");
  await expect(line).toHaveText(/^New/);
  await page.screenshot({
    path: testInfo.outputPath("conversation-new-line.png"),
  });
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`./api/conversations/${id}`)).json())
          .conversation.readMessageId,
    )
    .toBe(
      (
        await (await page.request.get(`./api/conversations/${id}`)).json()
      ).messages.at(-1).id,
    );
  // The line stays while the panel shows it; the row is read.
  await expect(line).toBeVisible();
  await panel.getByRole("link", { name: "Close thread" }).click();
  await expect(post).not.toHaveAttribute("data-unread");
  await expect(post).not.toContainText("1 new");
});

test("the filter starts over in another factory", async ({ page }) => {
  await page.goto("./f/default/threads");
  const filter = page.getByRole("radiogroup", { name: "Show" });
  await filter.getByRole("radio", { name: /^Conversations/ }).click();
  // A client-side move, so only the key on the factory starts it over.
  await page
    .locator(".desktop-sidebar")
    .getByRole("navigation", { name: "Factories" })
    .getByRole("link", { name: "harbor", exact: true })
    .click();
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  await expect(
    page
      .getByRole("radiogroup", { name: "Show" })
      .getByRole("radio", { name: /^All/ }),
  ).toBeChecked();
  const summaries = (
    await (await page.request.get("./api/f/harbor/conversations")).json()
  ).conversations as Summary[];
  expect(summaries.length).toBeGreaterThan(0);
});

test("a pasted screenshot and a picked log go with the question: chips while writing, a thumbnail and a chip in the thread, a paperclip on the row (#182) @proxy", async ({
  page,
}, testInfo) => {
  // In harbor: the counting test reads default's feed while others add to it.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./f/harbor/threads");
  const composer = page.getByLabel("Ask the Foreman of #harbor");
  await composer.click();
  // A 1×1 PNG pasted from the clipboard, as a screenshot tool leaves it.
  await composer.evaluate((input) => {
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      ),
      (c) => c.charCodeAt(0),
    );
    const data = new DataTransfer();
    data.items.add(new File([png], "image.png", { type: "image/png" }));
    input.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const chips = page.getByRole("list", { name: "Files to send" });
  await expect(chips.getByText(/^Pasted .*\.png$/)).toBeVisible();
  await expect(chips.locator("img")).toHaveCount(1);
  // The paperclip picks a text file; an SVG is refused in its chip.
  const picker = page.locator('.thread-composer input[type="file"]');
  await picker.setInputFiles([
    {
      name: "error.log",
      mimeType: "text/plain",
      buffer: Buffer.from("TypeError: x is undefined\n"),
    },
    {
      name: "logo.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from("<svg/>"),
    },
  ]);
  await expect(chips.locator('[data-state="refused"]')).toContainText(
    "SVG images are not supported",
  );
  await expect(chips.locator('[data-state="ready"]')).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("composer-files.png") });
  await page.getByRole("button", { name: "Remove logo.svg" }).click();

  const title = `The page is broken (${testInfo.project.name})`;
  await composer.fill(title);
  await page.getByRole("button", { name: "Ask the Foreman" }).click();
  await expect(page).toHaveURL(/conversation=\d+/);
  await expect(chips).toHaveCount(0);
  const id = Number(new URL(page.url()).searchParams.get("conversation"));
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  const image = panel
    .getByRole("list", { name: "Attached images" })
    .locator("img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1);
  await expect(panel.getByRole("link", { name: /error\.log/ })).toBeVisible();
  await expect(page.locator(`#conversation-${id}`)).toContainText("2 files");
  await page.screenshot({ path: testInfo.outputPath("thread-files.png") });
  expect(errors).toEqual([]);
});

test("a Work Item made from a Conversation shows its files under the request (#182) @proxy", async ({
  page,
}, testInfo) => {
  // In harbor: the counting test reads default's feed while others add to it.
  const upload = await page.request.post("./api/conversation-files", {
    multipart: {
      file: {
        name: "broken.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          "base64",
        ),
      },
    },
  });
  expect(upload.status()).toBe(201);
  const file = (await upload.json()).file.id as number;
  const started = await (
    await page.request.post("./api/f/harbor/conversations", {
      data: {
        message: `Broken page (${testInfo.project.name})`,
        files: [file],
      },
    })
  ).json();
  const made = await page.request.post(
    `./api/conversations/${started.conversation.id}/work-items`,
    {
      data: {
        title: `Fix the broken page (${testInfo.project.name})`,
        request: "The page is broken.",
        repo: null,
        spec: false,
      },
    },
  );
  expect(made.status()).toBe(201);
  const item = (await made.json()).item.id as number;
  await page.goto(`./items/${item}`);
  const image = page
    .getByRole("list", { name: "Attached images" })
    .getByRole("img", { name: "broken.png" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1);
  await expect(
    page.getByText(/1 file attached from the Conversation/),
  ).toBeVisible();
});

test("c#N in a message is a link that opens that Conversation beside its feed (#184)", async ({
  page,
}, testInfo) => {
  const post = async (message: string) =>
    (
      await (
        await page.request.post("./api/f/harbor/conversations", {
          data: { message },
        })
      ).json()
    ).conversation.id as number;
  const earlier = await post(`Onboarding idea (${testInfo.project.name})`);
  const later = await post(`lanjutkan c#${earlier} please`);
  await page.goto(`./f/harbor/threads?conversation=${later}`);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${later}`,
  });
  await panel.getByRole("link", { name: `c#${earlier}` }).click();
  await expect(page).toHaveURL(
    new RegExp(`/f/harbor/threads\\?conversation=${earlier}$`),
  );
  await expect(
    page.getByRole("complementary", { name: `Conversation #${earlier}` }),
  ).toBeVisible();
});

test("a link to an old done Work Item opens its day's done row and shows it (#230)", async ({
  page,
}) => {
  const items = (await (await page.request.get("./api/f/default/items")).json())
    .items as { id: number; group: string; thread: { createdAt: string } }[];
  const old = items
    .filter((item) => item.group === "complete")
    .sort((a, b) => a.thread.createdAt.localeCompare(b.thread.createdAt))[0];
  if (!old) throw new Error("The fixture has a done Work Item");
  await page.goto(`./f/default/threads?item=${old.id}`);
  const post = page.locator(`#thread-${old.id}`);
  await expect(post).toBeInViewport();
  await expect(
    page.locator(".thread-done-day", { has: post }).locator(".thread-done-row"),
  ).toHaveAttribute("aria-expanded", "true");
  // Without a selection the feed opens at its foot instead.
  await page.goto("./f/default/threads");
  await expect(page.locator(".thread-post").last()).toBeAttached();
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
});

const fromFoot = (page: import("@playwright/test").Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollHeight -
      window.innerHeight -
      window.scrollY,
  );

/** The first post wholly below the sticky header, and where it is. */
const reading = (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const post = [...document.querySelectorAll(".thread-post")].find(
      (one) => one.getBoundingClientRect().top > 150,
    );
    if (!post) throw new Error("No post is in view");
    return { id: post.id, top: post.getBoundingClientRect().top };
  });
const topOf = (page: import("@playwright/test").Page, id: string) =>
  page
    .locator(`[id="${id}"]`)
    .evaluate((post) => post.getBoundingClientRect().top);

test("the feed holds its foot for new posts; scrolled up, New activity takes the view down (#230)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("./f/default/threads");
  await expect(page.locator(".thread-post").last()).toBeAttached();
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);

  // At the foot, a new post shows right above the composer.
  const ask = async (message: string) =>
    (
      await (
        await page.request.post("./api/f/default/conversations", {
          data: { message },
        })
      ).json()
    ).conversation.id as number;
  const first = await ask(`Held at the foot (${testInfo.project.name})`);
  await expect(page.locator(`#conversation-${first}`)).toBeInViewport();
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
  const pill = page.getByRole("button", { name: "New activity below" });
  await expect(pill).toHaveCount(0);

  // Scrolled up by hand, the view stays put and the pill shows.
  await page.mouse.move(640, 300);
  await page.mouse.wheel(0, -2000);
  await expect.poll(() => fromFoot(page)).toBeGreaterThan(100);
  const second = await ask(`Lands below (${testInfo.project.name})`);
  await expect(pill).toBeVisible();
  await expect(page.locator(`#conversation-${second}`)).not.toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("new-below.png") });
  await pill.click();
  await expect(page.locator(`#conversation-${second}`)).toBeInViewport();
  await expect(pill).toHaveCount(0);
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
});

test("a post that lands while the feed scrolls itself down does not make it let go (#230)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  // Only this test's own growth: other tests post to this feed.
  await page.route("**/api/events", () => {});
  await page.goto("./f/default/threads");
  await expect(page.locator(".thread-post").last()).toBeAttached();
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
  // The page grows, and the feed's own last scroll is told after that. The
  // Operator clicked before, as on New activity below, but did not scroll.
  const grow = () =>
    page.evaluate(() => {
      window.dispatchEvent(new PointerEvent("pointerdown"));
      const post = document.createElement("div");
      post.style.height = "300px";
      document.querySelector(".thread-feed")?.append(post);
      window.dispatchEvent(new Event("scroll"));
    });
  await grow();
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
  // Scrolling up by hand still lets go.
  await page.mouse.move(640, 300);
  await page.mouse.wheel(0, -400);
  await expect.poll(() => fromFoot(page)).toBeGreaterThan(300);
  await grow();
  await page.waitForTimeout(300);
  expect(await fromFoot(page)).toBeGreaterThan(600);
});

test("a Work Item's thread that grows while it scrolls itself down does not let go", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.route("**/api/events", () => {});
  await page.goto("./f/default/threads?item=1");
  const thread = page.locator("[data-thread-scroll]");
  const below = (wheel = 0) =>
    thread.evaluate((el, top) => {
      if (top) el.scrollTop += top;
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    }, wheel);
  await expect(thread).toBeVisible();
  await expect.poll(() => below()).toBeLessThanOrEqual(1);
  const grow = () =>
    thread.evaluate((el) => {
      el.dispatchEvent(new PointerEvent("pointerdown"));
      const message = document.createElement("div");
      message.style.cssText = "height: 900px; flex-shrink: 0";
      el.append(message);
      el.dispatchEvent(new Event("scroll"));
    });
  await grow();
  await expect.poll(() => below()).toBeLessThanOrEqual(1);
  // Scrolling up still lets go.
  await below(-400);
  await expect.poll(() => below()).toBeGreaterThan(300);
  await page.waitForTimeout(100);
  await grow();
  await page.waitForTimeout(300);
  expect(await below()).toBeGreaterThan(1000);
});

test("opening a day's Done row keeps the row where it is (#230)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  // Live updates never connect, so the feed stays as it loaded. Other tests
  // post to it meanwhile: a post landing above the row moves it, and so does
  // closing it at the page's foot once the page has changed height.
  await page.route("**/api/events", () => {});
  await page.goto("./f/default/threads");
  const row = page.locator(".thread-done-row").last();
  await expect(row).toBeAttached();
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
  // By hand, so the feed lets go of its foot.
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent("pointerdown")),
  );
  await row.scrollIntoViewIfNeeded();
  // Where the row sits before and after a click, once the page has settled.
  const moved = () =>
    row.evaluate(async (button: HTMLElement) => {
      const before = button.getBoundingClientRect().top;
      button.click();
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      return button.getBoundingClientRect().top - before;
    });
  expect(await moved()).toBeCloseTo(0, 0);
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.locator(".thread-done-day .thread-post").first(),
  ).toBeAttached();
  expect(await moved()).toBeCloseTo(0, 0);
  await expect(row).toHaveAttribute("aria-expanded", "false");
});

test("live updates that connect late leave the page where it is (#251)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  let connect = () => {};
  const gate = new Promise<void>((resolve) => {
    connect = resolve;
  });
  await page.route("**/api/events", async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto("./f/default/threads");
  await expect(page.locator(".thread-done-row").last()).toBeAttached();
  await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
  // Scrolled up a little by hand, the feed no longer holds its foot.
  await page.mouse.move(640, 300);
  await page.mouse.wheel(0, -300);
  await expect.poll(() => fromFoot(page)).toBeGreaterThan(100);
  const { id, top } = await reading(page);
  const connected = page.waitForResponse("**/api/events");
  connect();
  await connected;
  // Any reload it causes renders well within this.
  await page.waitForTimeout(500);
  // The post being read is still there, give or take a line of its own.
  expect(Math.abs((await topOf(page, id)) - top)).toBeLessThan(50);
});

test("a post above that changes height leaves the post being read where it is (#251)", async ({
  page,
}) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 600 });
    // Live updates never connect, so the feed stays as it loaded.
    await page.route("**/api/events", () => {});
    await page.goto("./f/lighthouse/threads");
    await expect(page.locator(".thread-post").first()).toBeAttached();
    await expect.poll(() => fromFoot(page)).toBeLessThanOrEqual(8);
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(width / 2, 300);
    await page.mouse.wheel(0, -300);
    await expect.poll(() => fromFoot(page)).toBeGreaterThan(100);
    const { id, top } = await reading(page);
    // A post far above grows, then shrinks, as a new line in it would.
    const above = page.locator(".thread-post").nth(1);
    for (const padding of ["100px", ""]) {
      await above.evaluate((post: HTMLElement, value) => {
        post.style.paddingTop = value;
      }, padding);
      await expect
        .poll(async () => Math.abs((await topOf(page, id)) - top), {
          message: `${width}px, padding "${padding}"`,
        })
        .toBeLessThanOrEqual(1);
    }
  }
});

test("the feed loads older posts as it nears the top, keeps the post in view, and ends at the channel's beginning (#234)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("./f/lighthouse/threads");
  const log = (n: number) =>
    page.locator(".thread-post", {
      has: page.getByText(`Lighthouse log ${n}`, { exact: true }),
    });
  // The newest page: the latest 50 of 60, the newest by the composer.
  await expect(log(1)).toBeInViewport();
  await expect(log(50)).toBeAttached();
  await expect(log(51)).toHaveCount(0);
  const filter = page.getByRole("radiogroup", { name: "Show" });
  await expect(
    filter.getByRole("radio", { name: "Conversations, 60" }),
  ).toBeVisible();

  // Scrolling up by hand to the top loads the page before; the post that
  // was on screen stays where it was.
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent("pointerdown"));
    window.scrollTo(0, 0);
  });
  await expect(log(60)).toBeAttached();
  await expect(log(50)).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  // Nothing older: the channel's beginning.
  await page.evaluate(() => window.scrollTo(0, 0));
  const beginning = page.getByRole("heading", {
    name: "This is the very beginning of #lighthouse",
  });
  await expect(beginning).toBeInViewport();
  await expect(log(60)).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("feed-beginning.png") });
});

test("older posts still load when live updates reconnect as the feed asks for them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // The reconnect lands right after the request, before the page has rendered
  // it as loading, and cancels it.
  await page.addInitScript(() => {
    const sources: EventSource[] = [];
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        sources.push(this);
      }
    };
    const real = window.fetch;
    let reconnected = false;
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!reconnected && url.includes("before=")) {
        reconnected = true;
        queueMicrotask(() => {
          for (const source of sources) source.dispatchEvent(new Event("open"));
        });
        return new Promise((done) => setTimeout(done, 300)).then(() =>
          real(input, init),
        );
      }
      return real(input, init);
    };
  });
  await page.goto("./f/lighthouse/threads");
  const log = (n: number) =>
    page.locator(".thread-post", {
      has: page.getByText(`Lighthouse log ${n}`, { exact: true }),
    });
  await expect(log(1)).toBeInViewport();
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent("pointerdown"));
    window.scrollTo(0, 0);
  });
  await expect(log(60)).toBeAttached();
  await expect(log(50)).toBeInViewport();
});

test("older posts load when the browser reports the feed leaving its foot and reaching its top at once (#277)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // A busy browser hands over both records in one call: out of view as the
  // feed opens at its foot, then in view. Here the first waits for the second.
  await page.addInitScript(() => {
    const Real = window.IntersectionObserver;
    window.IntersectionObserver = class extends Real {
      constructor(
        callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        let held: IntersectionObserverEntry[] = [];
        super((entries, observer) => {
          held.push(...entries);
          const older = held[0]?.target.className === "thread-older";
          if (older && held.length === 1 && !held[0]?.isIntersecting) {
            document.documentElement.dataset.held = "";
            return;
          }
          const all = held;
          held = [];
          callback(all, observer);
        }, options);
      }
    };
  });
  await page.goto("./f/lighthouse/threads");
  await expect(page.locator("html")).toHaveAttribute("data-held", "");
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent("pointerdown"));
    window.scrollTo(0, 0);
  });
  await expect(
    page.locator(".thread-post", {
      has: page.getByText("Lighthouse log 60", { exact: true }),
    }),
  ).toBeAttached();
});

test("a link to a post past the first page loads older pages until it is there (#234)", async ({
  page,
}) => {
  const first = await (
    await page.request.get("./api/f/lighthouse/timeline")
  ).json();
  const older = await (
    await page.request.get(
      `./api/f/lighthouse/timeline?before=${encodeURIComponent(first.next)}`,
    )
  ).json();
  const oldest = older.posts.at(-1).conversation;
  expect(oldest.title).toBe("Lighthouse log 60");
  expect(older.next).toBeNull();
  await page.goto(`./f/lighthouse/threads?conversation=${oldest.id}`);
  await expect(page.locator(`#conversation-${oldest.id}`)).toBeInViewport();
  await expect(
    page.getByRole("complementary", { name: `Conversation #${oldest.id}` }),
  ).toBeVisible();
});

test("Delete permanently takes one archived Conversation, after a confirmation (#237)", async ({
  page,
}, testInfo) => {
  const title = `Delete me (${testInfo.project.name})`;
  const id = await archivedTalk(page, "default", title, false);
  const url = `./f/default/threads?conversation=${id}`;
  await page.goto(url);
  const panel = page.getByRole("complementary", {
    name: `Conversation #${id}`,
  });
  // Only an archived one can be deleted.
  const button = panel.getByRole("button", { name: "Delete permanently" });
  await expect(
    panel.getByRole("button", { name: "Archive", exact: true }),
  ).toBeVisible();
  await expect(button).toHaveCount(0);
  await panel.getByRole("button", { name: "Archive", exact: true }).click();

  // Cancel has the focus, and it and Escape delete nothing.
  const dialog = page.getByRole("dialog", {
    name: "Delete this Conversation permanently?",
  });
  await button.click();
  await expect(dialog).toContainText(
    `“${title}” will be deleted with its 2 messages`,
  );
  await expect(dialog).toContainText("This cannot be undone.");
  await expect(dialog).toContainText("Database backups made before now");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(panel).toContainText(title);
  expect((await page.request.get(`./api/conversations/${id}`)).status()).toBe(
    200,
  );

  await page
    .getByRole("radiogroup", { name: "Show" })
    .getByRole("radio", { name: /^Archived/ })
    .click();
  const post = page.locator(`#conversation-${id}`);
  await expect(post).toBeVisible();

  // ⌘K finds it now, and keeps the answer for a while.
  const palette = page.getByRole("dialog", { name: "Search or jump to" });
  const hit = palette.getByRole("option", { name: title });
  await page.keyboard.press("ControlOrMeta+k");
  await palette.getByRole("combobox").fill(title);
  await expect(hit).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);

  await button.click();
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.locator(".toast")).toContainText("Conversation deleted");
  await expect(page).toHaveURL(/\/f\/default\/threads$/);
  await expect(dialog).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(post).toHaveCount(0);
  // The same search is asked again, not answered from before the delete.
  await page.keyboard.press("ControlOrMeta+k");
  const answered = page.waitForResponse((r) =>
    r.url().includes(`search?q=${encodeURIComponent(title).slice(0, 6)}`),
  );
  await palette.getByRole("combobox").fill(title);
  expect((await (await answered).json()).conversations).toEqual([]);
  await expect(hit).toHaveCount(0);
});

test("A new message refuses the delete the dialog asked for; once deleted, another tab and an old link say so (#237)", async ({
  page,
  context,
}, testInfo) => {
  const title = `Gone (${testInfo.project.name})`;
  const id = await archivedTalk(page, "default", title);
  const url = `./f/default/threads?conversation=${id}`;
  const panelOf = (tab: Page) =>
    tab.getByRole("complementary", { name: `Conversation #${id}` });
  await page.goto(url);
  await panelOf(page)
    .getByRole("button", { name: "Delete permanently" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Delete this Conversation permanently?",
  });
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  await expect(confirm).toBeEnabled();
  await page.request.post(`./api/conversations/${id}/messages`, {
    data: { message: "/inbox" },
  });
  await page.request.post(`./api/conversations/${id}/archive`);
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("got a new message");

  const other = await context.newPage();
  await other.goto(url);
  const panel = panelOf(other);
  await expect(
    panel.getByLabel("Reply to the Foreman of #default"),
  ).toBeVisible();
  // ⌘K, open there on its title.
  const palette = other.getByRole("dialog", { name: "Search or jump to" });
  const hit = palette.getByRole("option", { name: title });
  await other.keyboard.press("ControlOrMeta+k");
  await palette.getByRole("combobox").fill(title);
  await expect(hit).toBeVisible();
  const shown = await page.request.get(
    `./api/conversations/delete-preview?id=${id}`,
  );
  const [seen] = (await shown.json()).conversations as SeenConversation[];
  const deleted = await page.request.post(`./api/conversations/${id}/delete`, {
    data: {
      lastMessageId: seen?.lastMessageId,
      archivedAt: seen?.archivedAt,
    },
  });
  expect(deleted.status()).toBe(200);
  await expect(hit).toHaveCount(0);
  await other.keyboard.press("Escape");
  const gone = "This Conversation was deleted or does not exist.";
  await expect(panel).toContainText(gone);
  await expect(panel).not.toContainText(title);
  await expect(panel.getByRole("textbox")).toHaveCount(0);
  await other.goto(`./c/${id}`);
  await expect(other.getByText(gone)).toBeVisible();
});

test("A bulk delete that loses a later answer says what it did, what it does not know and what it did not try (#237)", async ({
  page,
}, testInfo) => {
  const title = `Long archive (${testInfo.project.name})`;
  const id = await archivedTalk(page, "default", title);
  // A confirmation of 20,001: the real one, then ids that never existed.
  await page.route("**/api/conversations/delete-preview?*", async (route) => {
    const answer = await route.fetch();
    const preview = await answer.json();
    const [first] = (preview.conversations as SeenConversation[]).filter(
      (c) => c.id === id,
    );
    preview.conversations = [
      first,
      ...Array.from({ length: 20_000 }, (_, i) => ({
        ...first,
        id: 1_000_000 + i,
      })),
    ];
    await route.fulfill({ json: preview });
  });
  // The server gets only the real one of the first request, and the answer for
  // the others is made up: other tests share it. The second answer is lost.
  let requests = 0;
  await page.route("**/api/conversations/delete-archived", async (route) => {
    if (++requests > 1) return route.abort();
    const { scope, conversations } = route.request().postDataJSON();
    const [real, ...others] = conversations as SeenConversation[];
    const answer = await route.fetch({
      postData: { scope, conversations: [real] },
    });
    const done = await answer.json();
    expect(done).toEqual({ deleted: [id], skipped: [] });
    done.skipped = others.map((c) => ({ id: c.id, reason: "not_found" }));
    await route.fulfill({ json: done });
  });
  await page.goto(`./f/default/threads?conversation=${id}`);
  await page
    .getByRole("radiogroup", { name: "Show" })
    .getByRole("radio", { name: /^Archived/ })
    .click();
  await page.getByRole("button", { name: "Delete all archived" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Delete all archived Conversations of #default?",
  });
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  const toast = page.locator(".toast.bad");
  await expect(toast).toContainText("1 Conversation deleted, 9999 skipped");
  await expect(toast).toContainText(
    "No answer came for 10000 more: they may be deleted.",
  );
  await expect(toast).toContainText("1 was not tried.");
  expect(requests).toBe(2);
  // What it did shows: the dialog and the deleted one's panel are closed.
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/f\/default\/threads$/);
  await expect(page.locator(`#conversation-${id}`)).toHaveCount(0);
  expect((await page.request.get(`./api/conversations/${id}`)).status()).toBe(
    404,
  );
});

test("Delete all archived takes a factory's archive as the dialog counted it, and skips what came back (#237)", async ({
  page,
}) => {
  const ids: number[] = [];
  for (const name of ["one", "two", "three"])
    ids.push(await archivedTalk(page, "harbor", `Harbor ${name}`));
  const [one, two, back] = ids as [number, number, number];
  const active = await archivedTalk(page, "harbor", "Harbor active", false);
  const elsewhere = await archivedTalk(page, "lighthouse", "Kept");

  await page.goto(`./f/harbor/threads?conversation=${one}`);
  const filter = page.getByRole("radiogroup", { name: "Show" });
  const open = page.getByRole("button", { name: "Delete all archived" });
  await expect(filter).toBeVisible();
  await expect(open).toHaveCount(0);
  await filter.getByRole("radio", { name: "Archived, 3" }).click();
  await open.click();
  const dialog = page.getByRole("dialog", {
    name: "Delete all archived Conversations of #harbor?",
  });
  // Over the feed's sticky filter and composer, which clicks pass through.
  await expect(dialog).toHaveCSS("z-index", "50");
  await expect(dialog).toContainText(
    "3 archived Conversations of #harbor will be deleted with their 6 messages",
  );
  await expect(dialog).toContainText(
    "Conversations that Nakara archived automatically",
  );
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();

  // One comes back to the feed, and one more is archived, meanwhile.
  await page.request.post(`./api/conversations/${back}/unarchive`);
  const late = await archivedTalk(page, "harbor", "Harbor late");
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.locator(".toast")).toContainText(
    "2 Conversations deleted, 1 skipped",
  );
  await expect(page.locator(".toast")).toContainText("1 is back in the feed");
  // The panel showed one of them.
  await expect(page).toHaveURL(/\/f\/harbor\/threads$/);
  await expect(page.locator(`#conversation-${late}`)).toBeVisible();
  for (const id of [one, two])
    await expect(page.locator(`#conversation-${id}`)).toHaveCount(0);

  await open.click();
  await expect(dialog).toContainText("1 archived Conversation of #harbor");
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByText("Nothing archived")).toBeVisible();
  await expect(open).toHaveCount(0);
  await filter.getByRole("radio", { name: /^All/ }).click();
  await expect(page.locator(`#conversation-${active}`)).toBeVisible();
  await expect(page.locator(`#conversation-${back}`)).toBeVisible();
  for (const id of [active, back, elsewhere])
    expect((await page.request.get(`./api/conversations/${id}`)).status()).toBe(
      200,
    );
});

test("beside an open thread, the narrow feed keeps its filter on one line and Send inside the composer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1097, height: 805 });
  await page.goto("./f/default/threads?item=5");
  await expect(
    page.getByRole("complementary", { name: "Work item #5" }),
  ).toBeVisible();
  const box = async (selector: string) => {
    const found = await page.locator(selector).boundingBox();
    if (!found) throw new Error(`${selector} is not shown`);
    return found;
  };
  const composer = await box(".thread-composer-dock .thread-composer");
  for (const part of [".thread-composer-input", ".thread-send"]) {
    const inner = await box(`.thread-composer-dock ${part}`);
    expect(inner.x + inner.width).toBeLessThanOrEqual(
      composer.x + composer.width,
    );
  }
  // Every option fits its one-line segment, and all of them fit the column,
  // give or take a rounded pixel.
  expect(
    await page
      .locator(".thread-filter .segmented, .thread-filter .segmented-option")
      .evaluateAll((all) =>
        all.every(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.scrollHeight <= el.clientHeight + 1,
        ),
      ),
  ).toBe(true);
  // The counts give way, but stay in the options' names.
  await expect(
    page
      .getByRole("radiogroup", { name: "Show" })
      .getByRole("radio", { name: /^Work Items, \d+$/ }),
  ).toBeAttached();
});
