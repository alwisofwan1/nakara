import { expect, test } from "@playwright/test";

const REQUEST = `## Why
The digest lists **every** open item, so it is *long*.

- Group items by \`stage\`
- Link each one
  1. nested step

\`\`\`ts
const digest = items.filter((item) => item.open);
\`\`\`

See [the spec](https://example.com/spec) or https://example.com/raw.
<script>window.injected = true</script> <b>not bold</b>
[bad link](javascript:alert(1))`;

test("a work item's request renders as Markdown, with raw HTML as text", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const create = async (title: string, request: string) => {
    const created = await page.request.post("./api/f/default/items", {
      data: { title, request, budgetUsd: 5, requester: "alwi" },
    });
    expect(created.status()).toBe(201);
    return ((await created.json()) as { id: number }).id;
  };
  const id = await create("Markdown request", REQUEST);
  const plain = await create(
    "Plain request",
    "First line\nSecond line https://example.com/plain\n\nA new paragraph.",
  );

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`./items/${id}`);
    const request = page.locator(".markdown").first();
    // Headings sit under the page title (## is h4); lists, emphasis and code
    // are formatted.
    await expect(
      request.getByRole("heading", { level: 4, name: "Why" }),
    ).toBeVisible();
    await expect(request.locator("strong")).toHaveText("every");
    await expect(request.locator("em")).toHaveText("long");
    await expect(request.locator("ul > li")).toHaveCount(2);
    await expect(request.locator("ol > li")).toHaveText("nested step");
    await expect(request.locator(":not(pre) > code")).toHaveText("stage");
    await expect(request.locator("pre code")).toContainText(
      "const digest = items.filter",
    );
    // Links open in a new tab with no opener; a bare URL links too.
    const spec = request.getByRole("link", { name: "the spec" });
    await expect(spec).toHaveAttribute("href", "https://example.com/spec");
    await expect(spec).toHaveAttribute("target", "_blank");
    await expect(spec).toHaveAttribute("rel", /noopener/);
    await expect(
      request.getByRole("link", { name: "https://example.com/raw" }),
    ).toBeVisible();
    // Raw HTML shows as text, never as markup; a javascript: link goes nowhere.
    await expect(request).toContainText(
      "<script>window.injected = true</script>",
    );
    await expect(request).toContainText("<b>not bold</b>");
    await expect(request.locator("script, b")).toHaveCount(0);
    expect(await page.evaluate(() => "injected" in window)).toBe(false);
    await expect(request.getByText("bad link")).toBeVisible();
    await expect(request.getByRole("link", { name: "bad link" })).toHaveCount(
      0,
    );
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`markdown-${width}.png`),
      fullPage: true,
    });
  }

  // Plain text reads as typed: its line breaks stay and its URL links.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`./items/${plain}`);
  const text = page.locator(".markdown").first();
  // biome-ignore lint/performance/useDomNodeTextContent: line breaks as shown.
  expect(await text.innerText()).toBe(
    "First line\nSecond line https://example.com/plain\n\nA new paragraph.",
  );
  await expect(
    text.getByRole("link", { name: "https://example.com/plain" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
