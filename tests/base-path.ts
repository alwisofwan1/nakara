import { test as base, expect } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

/**
 * Playwright's test, failing when the page requests one of our URLs outside
 * the project's base path. The server also answers paths without the prefix,
 * for proxies that strip it (src/web/server.ts), so a URL that lost
 * /proxy/7788 works in the fixture and is a 404 behind a real proxy. Specs
 * with a `@proxy` test import this one.
 */
export const test = base.extend<{ insideBasePath: undefined }>({
  insideBasePath: [
    async ({ page, baseURL }, use) => {
      const { origin, pathname } = new URL(baseURL ?? "");
      const outside: string[] = [];
      page.on("request", (request) => {
        const url = request.url(); // A blob: URL has our origin too.
        if (url.startsWith(`${origin}/`) && !url.startsWith(origin + pathname))
          outside.push(`${request.method()} ${url}`);
      });
      await use(undefined);
      expect(outside, "requests outside the base path").toEqual([]);
    },
    { auto: true },
  ],
});
