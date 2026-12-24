// The secret store: a dotenv file only the Nakara user can read. Agents get
// the names their definition declares, never Nakara's own environment.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseEnv } from "node:util";

/** Every `NAME=value` in the store; no file is an empty store. */
export async function readSecrets(
  path: string,
): Promise<Record<string, string>> {
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return {};
  if (info.mode & 0o077)
    throw new Error(
      `${path} is open to group or others (mode ${(info.mode & 0o777).toString(8)}); run chmod 600 ${path}`,
    );
  return parseEnv(await readFile(path, "utf8")) as Record<string, string>;
}

/** The values of `names`; throws naming each one the store lacks. */
export async function pickSecrets(
  path: string,
  names: readonly string[],
): Promise<Record<string, string>> {
  const store = await readSecrets(path);
  const missing = names.filter((n) => !store[n]);
  if (missing.length)
    throw new Error(
      `secret${missing.length > 1 ? "s" : ""} ${missing.join(", ")} not in ${path}`,
    );
  return Object.fromEntries(names.map((n) => [n, store[n] as string]));
}

/** A secret's name: upper-case letters, digits and _, starting with a letter. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;

const lineName = (line: string) =>
  /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];

/**
 * Rewrites the store with `edit` applied to its lines, keeping every other
 * line and comment: through a mode-600 file in the same folder, renamed over
 * the old one, so a reader never sees half a file or an open mode.
 */
async function rewrite(
  path: string,
  edit: (lines: string[]) => string[],
): Promise<void> {
  await readSecrets(path); // refuses a store open to others
  const text = await readFile(path, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    },
  );
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const next = edit(lines);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, next.length ? `${next.join("\n")}\n` : "", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * `value` as a dotenv line reads it back: bare when plain, else in the first
 * of ' " ` it does not hold (Node's dotenv takes no escapes); null when it
 * holds all three.
 */
function dotenvValue(value: string): string | null {
  if (/^[\w@%+=:,./-]*$/.test(value)) return value;
  const mark = ["'", '"', "`"].find((q) => !value.includes(q));
  return mark ? `${mark}${value}${mark}` : null;
}

/** Sets `name` to `value` in the store: replaces its line, or appends one. */
export async function writeSecret(
  path: string,
  name: string,
  value: string,
): Promise<void> {
  if (!SECRET_NAME.test(name))
    throw new Error(
      `${name} is not a secret name: use A–Z, 0–9 and _, starting with a letter`,
    );
  if (/[\r\n]/.test(value)) throw new Error("A secret's value is one line");
  if (!value) throw new Error("A secret's value is not empty");
  const quoted = dotenvValue(value);
  if (quoted === null)
    throw new Error("A secret's value cannot hold all of ' \" and `");
  const line = `${name}=${quoted}`;
  await rewrite(path, (lines) => {
    let replaced = false;
    const out = lines.flatMap((l) => {
      if (lineName(l) !== name) return [l];
      if (replaced) return [];
      replaced = true;
      return [line];
    });
    return replaced ? out : [...out, line];
  });
  const check = await readSecrets(path);
  if (check[name] !== value)
    throw new Error(`${name} could not be written so the store reads it back`);
}

/** Takes `name` out of the store; nothing when it is not there. */
export async function removeSecret(path: string, name: string): Promise<void> {
  await rewrite(path, (lines) => lines.filter((l) => lineName(l) !== name));
}
