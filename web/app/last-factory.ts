import { defaultFactory, factories } from "./runtime";

/** The factory the Operator last had open, remembered in this browser. */
const KEY = "nakara:last-factory";

export function rememberFactory(slug: string): void {
  try {
    localStorage.setItem(KEY, slug);
  } catch {
    // Storage can be blocked; Search then asks the default factory.
  }
}

/** Its slug, while it is still among `known`; else the default factory's. */
export function lastFactory(
  known: readonly { slug: string }[] = factories,
): string {
  let slug: string | null = null;
  try {
    slug = localStorage.getItem(KEY);
  } catch {
    // As above.
  }
  return (
    known.find((factory) => factory.slug === slug)?.slug ??
    known[0]?.slug ??
    defaultFactory.slug
  );
}
