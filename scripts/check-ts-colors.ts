/**
 * TypeScript complements the CSS and Biome checks: a colour belongs in
 * `@theme`, so `web/` code may not carry one as a string. Stored data is the
 * exception: the factory avatar palette (`AVATAR_COLORS`) is kept as hex
 * because the factory saves the chosen value.
 */
const hexColor = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const colorFunction =
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;
const stringLiteral = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

/** Files allowed to hold colour literals, relative to `web/`. */
export const COLOR_DATA_FILES = new Set(["features/wizard/wizard-state.ts"]);

export function checkTsColors(source: string, file: string): string[] {
  const errors: string[] = [];
  for (const match of source.matchAll(stringLiteral)) {
    const text = (match[2] ?? "").trim();
    if (hexColor.test(text) || colorFunction.test(text)) {
      const line = source.slice(0, match.index).split("\n").length;
      errors.push(
        `${file}:${line}: colour literal outside @theme: ${text} (use a token)`,
      );
    }
  }
  return errors;
}

/** Whether a `web/` file is checked: TypeScript, not a test, not generated. */
export function isCheckedTsFile(file: string): boolean {
  return (
    /\.tsx?$/.test(file) &&
    !/\.test\.tsx?$/.test(file) &&
    file !== "routeTree.gen.ts" &&
    !COLOR_DATA_FILES.has(file)
  );
}
