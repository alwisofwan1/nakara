// The channel feed in tests (#230, #234): scrolled as the Operator would, so
// the feed lets go of its foot, and older pages loaded on the way up.
import { expect, type Page } from "@playwright/test";

/**
 * Scroll the feed to its top by hand, again and again, until every older
 * page is in and the channel's beginning shows (#234).
 */
export async function loadHistory(page: Page) {
  const beginning = page.getByRole("heading", {
    name: /^This is the very beginning of/,
  });
  await expect(async () => {
    await page.evaluate(() => {
      window.dispatchEvent(new PointerEvent("pointerdown"));
      window.scrollTo(0, 0);
    });
    await expect(beginning).toBeInViewport({ timeout: 1000 });
  }).toPass();
}

/** Back to the newest post, by hand. */
export async function toFoot(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent("pointerdown"));
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
}
