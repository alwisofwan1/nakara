import { expect, test } from "./base-path.ts";

// Every other spec sends the token as a header (playwright.config.ts). A
// browser has only the cookie that ?token= sets, and EventSource can send
// nothing else.
test.use({ extraHTTPHeaders: {} });

test("the token link signs the browser in, for the API and live updates @proxy @dev", async ({
  page,
  baseURL,
}, testInfo) => {
  // Vite proxies the API, the health check and MCP; they answer for themselves.
  for (const path of ["./api/status", "./mcp"]) {
    const refused = await page.request.get(path);
    expect(refused.status(), path).toBe(401);
    expect((await refused.json()).error.code).toBe("unauthorized");
  }
  expect((await (await page.request.get("./healthz")).json()).ok).toBe(true);

  // Vite serves the pages itself, so the link is the server's own (README,
  // "React web development"); cookies ignore the port.
  const signIn =
    testInfo.project.name === "dev" ? "http://127.0.0.1:7791/" : "./";
  await page.goto(`${signIn}?token=smoke-token`);
  await expect(page).toHaveURL(/\/f\/default\/activity$/);

  // The full URL: in dev, the page above has a stream of its own on 7791.
  const events = page.waitForResponse(new URL("./api/events", baseURL).href);
  await page.goto("./inbox");
  await expect(page.getByRole("list", { name: "Needs you" })).toContainText(
    "Smoke test work item",
  );
  expect((await events).status()).toBe(200);
});
