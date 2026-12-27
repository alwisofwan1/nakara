import type { Page } from "@playwright/test";

/**
 * Every visible text in the page, with its contrast against what is painted
 * behind it. Colours are read back through a canvas, so light-dark(),
 * color-mix() and translucent tokens all resolve the way the browser paints
 * them. Large text (24px, or 18.66px bold) needs 3:1, the rest 4.5:1.
 * Disabled controls and decorative (aria-hidden) text are exempt, as WCAG
 * allows. `edges` are controls whose border, or their fill when they have
 * none, needs 3:1 against what is behind them.
 */
export function lowContrastTexts(page: Page, edges: string[] = []) {
  return page.evaluate((edges) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No canvas");
    const rgba = (color: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (
      top: [number, number, number, number],
      below: [number, number, number],
    ): [number, number, number] => [
      top[0] * top[3] + below[0] * (1 - top[3]),
      top[1] * top[3] + below[1] * (1 - top[3]),
      top[2] * top[3] + below[2] * (1 - top[3]),
    ];
    const channel = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: [number, number, number]) =>
      0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const ratio = (
      a: [number, number, number],
      b: [number, number, number],
    ) => {
      const [x, y] = [luminance(a), luminance(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const failures: string[] = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const seen = new Set<Element>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !node.textContent?.trim()) continue;
      seen.add(el);
      if (
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      if (
        el.closest(
          ":disabled, [aria-disabled='true'], [aria-hidden='true'], .sr-only, [inert]",
        )
      )
        continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      // Paint the backgrounds from the root down to the element.
      const chain: Element[] = [];
      let opacity = 1;
      let skip = false;
      for (let e: Element | null = el; e; e = e.parentElement) {
        chain.unshift(e);
        const style = getComputedStyle(e);
        opacity *= Number(style.opacity);
        if (style.backgroundImage !== "none") skip = true;
      }
      if (skip) continue;
      // body paints an opaque bg-bg, so the start colour never shows.
      let behind: [number, number, number] = [255, 255, 255];
      for (const e of chain)
        behind = over(rgba(getComputedStyle(e).backgroundColor), behind);
      const style = getComputedStyle(el);
      const fg = rgba(style.color);
      const text = over([fg[0], fg[1], fg[2], fg[3] * opacity], behind);
      const size = Number.parseFloat(style.fontSize);
      const large =
        size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const value = ratio(text, behind);
      if (value < (large ? 3 : 4.5))
        failures.push(
          `${value.toFixed(2)}:1 "${node.textContent.trim().slice(0, 40)}" <${el.tagName.toLowerCase()} class="${el.className}">`,
        );
    }
    for (const selector of edges) {
      const el = document.querySelector(selector);
      if (!el) {
        failures.push(`${selector} is not on the page`);
        continue;
      }
      let behind: [number, number, number] = [255, 255, 255];
      const chain: Element[] = [];
      for (let e = el.parentElement; e; e = e.parentElement) chain.unshift(e);
      for (const e of chain)
        behind = over(rgba(getComputedStyle(e).backgroundColor), behind);
      const style = getComputedStyle(el);
      const edge = rgba(
        Number.parseFloat(style.borderTopWidth)
          ? style.borderTopColor
          : style.backgroundColor,
      );
      const value = ratio(over(edge, behind), behind);
      if (value < 3) failures.push(`${value.toFixed(2)}:1 edge of ${selector}`);
    }
    return failures;
  }, edges);
}
