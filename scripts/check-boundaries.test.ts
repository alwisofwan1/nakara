import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { test } from "node:test";
import { checkCss } from "./check-css.ts";
import { checkTsColors, isCheckedTsFile } from "./check-ts-colors.ts";

// Exercise the actual Biome configuration, not a copy of its rules.
test("web lint rejects non-token styles and server imports", () => {
  const dir = "web/__lint_probe__";
  mkdirSync(dir, { recursive: true });
  try {
    for (const [source, rule] of [
      [
        'export const probe = <div className="bg-red-500" />;',
        "noTailwindRawColors",
      ],
      [
        'export const probe = <div className="bg-[#123456]" />;',
        "noTailwindArbitraryValue",
      ],
      [
        'export const probe = <div className="p-[17px]" />;',
        "noTailwindArbitraryValue",
      ],
      ['export { Store } from "../../src/db.ts";', "noRestrictedImports"],
      [
        'import { Store } from "../../src/db.ts"; export { Store };',
        "noRestrictedImports",
      ],
      [
        'import type { Store } from "../../src/db.ts"; export type { Store };',
        "noRestrictedImports",
      ],
      [
        'import { createApi } from "../../src/web/api.ts"; export { createApi };',
        "only be imported with import type",
      ],
      ['import "../../src/web/api.ts";', "only be imported with import type"],
      [
        'export { createApi } from "../../src/web/api.ts";',
        "only be imported with import type",
      ],
      [
        'export const api = import("../../src/web/api.ts");',
        "only be imported with import type",
      ],
      [
        'export * as api from "../../src/web/api.ts";',
        "only be imported with import type",
      ],
    ]) {
      assert.ok(source && rule);
      writeFileSync(`${dir}/probe.tsx`, source);
      const result = spawnSync(
        "node_modules/.bin/biome",
        ["lint", `${dir}/probe.tsx`],
        { encoding: "utf8" },
      );
      assert.notEqual(result.status, 0, `Expected lint to reject: ${source}`);
      assert.ok(
        (result.stdout + result.stderr).includes(rule),
        result.stdout + result.stderr,
      );
    }
    writeFileSync(
      `${dir}/probe.tsx`,
      'import type { AppType } from "../../src/web/api.ts"; export type { AppType };',
    );
    const result = spawnSync(
      "node_modules/.bin/biome",
      ["lint", `${dir}/probe.tsx`],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("web CSS uses tokens outside theme definitions", () => {
  for (const file of readdirSync("web", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (file.endsWith(".css"))
      assert.deepEqual(
        checkCss(readFileSync(`web/${file}`, "utf8"), `web/${file}`),
        [],
      );
  }
});

test("web CSS modules stay under 700 lines each", () => {
  for (const file of readdirSync("web", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!file.endsWith(".css")) continue;
    const lines = readFileSync(`web/${file}`, "utf8").split("\n").length;
    assert.ok(
      lines <= 700,
      `web/${file} has ${lines} lines; split it into web/styles/ modules`,
    );
  }
});

test("CSS token enforcement rejects arbitrary apply values and every literal color form", () => {
  for (const source of [
    ".probe { @apply bg-[#123456]; }",
    ".probe { @apply p-[17px]; }",
    ".probe { @apply bg-red-500; }",
    ".probe { color: #ff0000; }",
    ".probe { color: rgb(255 0 0); }",
    ".probe { color: hsl(0 100% 50%); }",
    ".probe { color: rebeccapurple; }",
    ".probe { border: 1px solid RED; }",
    ".probe { --custom: #fff; }",
    ".probe { background: linear-gradient(red, var(--color-bg)); }",
    "@media (width > 700px) { .probe { color: #f00; } }",
  ])
    assert.ok(checkCss(source, "probe.css").length > 0, source);
  assert.deepEqual(
    checkCss(
      '@theme { --color-test: #ff0000; } .probe { @apply bg-bg; color: var(--color-text); background: color-mix(in srgb, var(--color-text) 35%, transparent); content: "red"; background-image: url("red.png"); }',
      "allowed.css",
    ),
    [],
  );
});

test("web TypeScript holds no colour literals outside stored data", () => {
  for (const file of readdirSync("web", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (isCheckedTsFile(file))
      assert.deepEqual(
        checkTsColors(readFileSync(`web/${file}`, "utf8"), `web/${file}`),
        [],
      );
  }
});

test("TypeScript colour enforcement rejects every literal colour form", () => {
  for (const source of [
    'const c = "#6d4aff";',
    "const c = '#fff';",
    "const c = `#18161f80`;",
    'const s = { color: "rgb(255 0 0)" };',
    'const s = { background: "oklch(60% 0.2 290)" };',
    'const s = { background: "color-mix(in srgb, red 10%, white)" };',
    'export const probe = <div style={{ color: "#ff0000" }} />;',
  ])
    assert.ok(checkTsColors(source, "probe.tsx").length > 0, source);
  assert.deepEqual(
    checkTsColors(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: probe source text
      'const id = `#${item.id}`; const label = "#142 needs you"; const c = "var(--color-accent)"; const cls = "bg-attn-soft text-attn";',
      "allowed.tsx",
    ),
    [],
  );
  assert.equal(isCheckedTsFile("features/wizard/wizard-state.ts"), false);
  assert.equal(isCheckedTsFile("features/wizard/wizard-state.test.ts"), false);
  assert.equal(isCheckedTsFile("routes/inbox.tsx"), true);
});

// tests/base-path.ts fails a test that leaves the base path; Playwright's own
// `test` would let it pass.
test("specs with a @proxy test import the base path guard", () => {
  const specs = readdirSync("tests")
    .filter((file) => file.endsWith(".spec.ts"))
    .map((file) => ({ file, source: readFileSync(`tests/${file}`, "utf8") }))
    .filter(({ source }) => source.includes("@proxy"));
  assert.ok(specs.length > 0);
  for (const { file, source } of specs)
    assert.match(
      source,
      /^import \{(?:[^}]*,)?\s*test\s*(?:,[^}]*)?\} from "\.\/base-path\.ts";/m,
      `tests/${file} has a @proxy test, so import \`test\` from "./base-path.ts"`,
    );
});
