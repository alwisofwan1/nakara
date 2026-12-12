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

test("the composer sends on Enter, adds a line on Shift+Enter, and mentions an agent", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = await itemId(page, "Verify the retry flow");
  const agents = (await (
    await page.request.get("./api/f/default/agents")
  ).json()) as { name: string; harness: string }[];
  const target = agents.find((a) => a.name === "review") ?? agents[0];
  if (!target) throw new Error("The fixture factory has agents");
  // The dev project shares this server with root: each sends its own text.
  const tag = testInfo.project.name;

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`./items/${id}`);
    const conversation = page.getByRole("region", { name: "Conversation" });
    const input = page.getByRole("combobox", { name: "Message the factory" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(input).toHaveAttribute("placeholder", "Reply to the Foreman…");
    await expect(page.getByText("Enter to send · Shift+Enter")).toHaveCount(1);

    // An empty box cannot send, by button or by Enter.
    await expect(send).toBeDisabled();
    await input.press("Enter");
    await expect(input).toHaveValue("");

    // Shift+Enter adds a line; the box grows with it.
    const before = await input.evaluate((el) => el.clientHeight);
    await input.fill(`First line (${tag} ${width})`);
    await input.press("Shift+Enter");
    await input.pressSequentially("second line");
    await input.press("Shift+Enter");
    await input.pressSequentially("third line");
    await expect(input).toHaveValue(
      `First line (${tag} ${width})\nsecond line\nthird line`,
    );
    expect(await input.evaluate((el) => el.clientHeight)).toBeGreaterThan(
      before,
    );

    // Typing @ opens the agents, filtered as you type; Escape closes them.
    await input.pressSequentially(" @");
    const list = page.getByRole("listbox", { name: "Agents" });
    // The factory's agents, and verify, whose live run on this item keeps it
    // in the list though the definition has no verify agent.
    await expect(list.getByRole("option")).toHaveCount(agents.length + 1);
    await expect(
      list.getByRole("option").filter({ hasText: "@verify" }),
    ).toContainText("working");
    await expect(list).toContainText(`@${target.name}`);
    await expect(list).toContainText(target.harness);
    await page.screenshot({
      path: testInfo.outputPath(`mention-list-${width}.png`),
    });
    await input.press("Escape");
    await expect(list).toHaveCount(0);
    await input.press("Backspace");

    // The @ button starts a mention; arrows and Enter choose one by keyboard.
    await page.getByRole("button", { name: "Mention an agent" }).click();
    await expect(input).toBeFocused();
    await input.pressSequentially(target.name.slice(0, 3));
    const options = list.getByRole("option");
    const names = await options.allTextContents();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names)
      expect(name.toLowerCase()).toContain(target.name.slice(0, 3));
    const index = names.findIndex((n) => n.startsWith(`@${target.name}`));
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    for (let i = 0; i < index; i++) await input.press("ArrowDown");
    await expect(options.nth(index)).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      (await options.nth(index).getAttribute("id")) ?? "",
    );
    await input.press("Enter");
    await expect(list).toHaveCount(0);
    const text = `First line (${tag} ${width})\nsecond line\nthird line @${target.name} `;
    await expect(input).toHaveValue(text);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`composer-${width}.png`),
      fullPage: true,
    });

    // Enter sends it as today's message; the conversation shows it.
    await input.pressSequentially("please look.");
    await expect(send).toBeEnabled();
    await input.press("Enter");
    await expect(input).toHaveValue("");
    const sent = conversation
      .getByRole("article")
      .filter({ hasText: `First line (${tag} ${width})` });
    await expect(sent).toContainText(`@${target.name} please look.`);
    await expect(sent).toContainText("You");
  }
  expect(errors).toEqual([]);
});

test("while the Foreman asks, the composer still sends a message and the card takes the answer", async ({
  page,
}) => {
  await page.goto(`./items/${await itemId(page, "Retry the last agent")}`);
  await expect(
    page.getByRole("combobox", { name: "Message the factory" }),
  ).toHaveAttribute("placeholder", "Reply to the Foreman…");
  await expect(
    page
      .getByRole("region", { name: "Action" })
      .getByRole("button", { name: "Send answer" }),
  ).toBeVisible();
});
