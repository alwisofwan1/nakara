// Tests that write harbor's definition: one at a time across the workers, and
// each finds the files as the server started with them.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type APIRequestContext, test as base } from "@playwright/test";
import { smokeHarborDir } from "./smoke.ts";

async function files(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const found = new Map<string, string>();
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile()) found.set(path, await readFile(path, "utf8"));
  }
  return found;
}

/** Waits until no other test has harbor's definition; tests/server.ts frees a lost one. */
async function take(lock: string): Promise<void> {
  try {
    await mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    await new Promise((done) => setTimeout(done, 200));
    await take(lock);
  }
}

export const reloadHarbor = (request: APIRequestContext) =>
  request.post("./api/f/harbor/definition/reload");

export const test = base.extend<{
  /** Harbor's definition directory: this test's alone, and put back after it. */
  harborDir: string;
}>({
  harborDir: [
    async ({ baseURL, request }, use) => {
      const dir = smokeHarborDir(Number(new URL(baseURL ?? "").port));
      const lock = `${dir}.lock`;
      await take(lock);
      const before = await files(dir);
      try {
        await use(dir);
      } finally {
        for (const [path, text] of await files(dir))
          if (!before.has(path))
            // With its folder, when a test made that too.
            await rm(
              [...before.keys()].some((kept) => kept.startsWith(dirname(path)))
                ? path
                : dirname(path),
              { recursive: true, force: true },
            );
          else if (before.get(path) !== text)
            await writeFile(path, before.get(path) ?? "");
        for (const [path, text] of before) {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, text);
        }
        await reloadHarbor(request);
        await rm(lock, { recursive: true });
      }
    },
    // The wait for the other tests is not this test's time.
    { timeout: 300_000 },
  ],
});
