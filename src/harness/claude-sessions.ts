// The sessions Claude Code keeps on the host for turns that ran without a
// sandbox (NAKARA_ALLOW_HOST_FOREMAN=1). A sandboxed turn's are in its own
// container home, and codex and pi keep theirs in a folder Nakara gives them.
import { lstat, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** A Claude session's id, the only name removed here. */
export const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What a session leaves beside its transcript, each named by its id. */
const BESIDE = ["session-env", "file-history", "tasks", "todos", "debug"];

/**
 * Remove these sessions from the operator's own Claude folder (#237): their
 * transcripts under every project, and what is kept beside them. Only names
 * that are one of these ids, or start with it and `.` or `-`, are touched. A
 * host turn gets HOME and never CLAUDE_CONFIG_DIR (hostEnv), so its sessions
 * are in ~/.claude. A link in place of `projects`, a project or a folder
 * beside them is not followed: what it holds stays.
 */
export async function removeHostSessions(
  ids: readonly string[],
  store = join(process.env.HOME || homedir(), ".claude"),
): Promise<void> {
  const own = new Set(ids.filter((id) => SESSION_ID.test(id)));
  if (!own.size) return;
  const projects = join(store, "projects");
  const dirs = (await realFolder(projects))
    .filter((e) => e.isDirectory())
    .map((e) => join(projects, e.name));
  for (const dir of [...dirs, ...BESIDE.map((name) => join(store, name))])
    for (const { name } of await realFolder(dir))
      if (own.has(name.slice(0, 36)) && /^([.-]|$)/.test(name.slice(36)))
        await rm(join(dir, name), { recursive: true, force: true });
}

/** What a folder holds; nothing when a link stands there. */
const realFolder = async (dir: string) =>
  (await lstat(dir).catch(() => undefined))?.isSymbolicLink()
    ? []
    : folder(dir);

/** What a folder holds; nothing when there is no such folder. */
export const folder = async (dir: string) =>
  readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    },
  );
