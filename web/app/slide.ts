import type { ParsedLocation, RouterOptions } from "@tanstack/react-router";
import { isPhone } from "./phone";
import { slide } from "./phone-nav";

const place = ({ pathname, search, state }: ParsedLocation) => ({
  pathname,
  search: search as Record<string, unknown>,
  index: state.__TSR_index,
});

type SlideIn = RouterOptions<never, never>["defaultViewTransition"];

/**
 * A phone's pages slide (phone.css has the motion). Undefined where the
 * browser cannot tell a slide from its own cross-fade: nothing moves there.
 */
export const slideIn: SlideIn = CSS.supports(
  "selector(:active-view-transition-type(a))",
)
  ? {
      types: ({ fromLocation, toLocation }) => {
        if (
          !isPhone() ||
          matchMedia("(prefers-reduced-motion: reduce)").matches
        )
          return false;
        const way = slide({
          from: fromLocation && place(fromLocation),
          to: place(toLocation),
        });
        return way && [way];
      },
    }
  : undefined;
