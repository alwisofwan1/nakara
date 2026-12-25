// An agent writes everything below its item's directory, so a folder there may
// be a symlink it planted. Nakara checks before it reads or writes through one
// (ADR 0003): a clone inside the Meta Repository is reached through a folder
// the agent can replace.
import { lstat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** Throws unless every folder from `root` (Nakara's own) down to `path` is a real directory. */
export async function assertPlainDir(
  root: string,
  path: string,
): Promise<void> {
  let at = root;
  for (const part of relative(root, path).split(sep)) {
    at = join(at, part);
    if (part === ".." || !(await lstat(at)).isDirectory())
      throw new Error(`${at} is not a directory`);
  }
}
