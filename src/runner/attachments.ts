// Images and text files attached to a Conversation (#182): what is accepted,
// decided from the content, never from the sender's name or type, and where
// the bytes live. SVG is refused: served inline it would run script.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { extname, join } from "node:path";

/** A file is at most this large (as evidence). */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
/** A message carries at most this many files. */
export const FILES_PER_MESSAGE = 10;

export type FileKind = "image" | "text";

export type Classified = { kind: FileKind; mime: string } | { refused: string };

const IMAGES: { mime: string; test: (b: Uint8Array) => boolean }[] = [
  {
    mime: "image/png",
    test: (b) =>
      b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  {
    mime: "image/jpeg",
    test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: "image/gif",
    test: (b) => ascii(b, 0, 4) === "GIF8",
  },
  {
    mime: "image/webp",
    test: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
  },
];

const ascii = (b: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...b.subarray(from, to));

/** Kinds the Operator often sends that Nakara does not read yet, named in the refusal. */
const NAMED: Record<string, string> = {
  ".pdf": "PDFs are not supported yet",
  ".svg": "SVG images are not supported",
  ".doc": "Word files are not supported",
  ".docx": "Word files are not supported",
  ".xls": "spreadsheets are not supported",
  ".xlsx": "spreadsheets are not supported",
  ".zip": "archives are not supported",
};

/**
 * Whether a file is accepted and as what: an image by its magic bytes, else
 * text when it is valid UTF-8 with no NUL byte; anything else is refused
 * with a reason the Operator can read.
 */
export function classify(name: string, bytes: Uint8Array): Classified {
  if (bytes.byteLength === 0) return { refused: "the file is empty" };
  if (bytes.byteLength > FILE_MAX_BYTES)
    return {
      refused: `it is larger than ${FILE_MAX_BYTES / 1024 / 1024} MB`,
    };
  const image = IMAGES.find((i) => i.test(bytes));
  if (image) return { kind: "image", mime: image.mime };
  const named = NAMED[extname(name).toLowerCase()];
  if (named) return { refused: named };
  if (bytes.includes(0))
    return { refused: "only images and text files are supported" };
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { refused: "only images and text files are supported" };
  }
  return { kind: "text", mime: "text/plain; charset=utf-8" };
}

/** A name safe on disk and in a prompt: no folders, no control characters, at most 100 characters. */
export function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Control characters are what is removed.
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (!clean) return "file";
  if (clean.length <= 100) return clean;
  const ext = extname(clean).slice(0, 12);
  return `${clean.slice(0, 100 - ext.length)}${ext}`;
}

/**
 * Where every attached file's bytes live, one folder for all, outside every
 * workspace. A turn gets its Conversation's files as read-only links in its
 * own folder, never this one.
 */
export const filesDir = (workDir: string) =>
  join(workDir, "conversation-files");

/** A file's name in its folder: its id first, so two files may share a name. */
export const fileName = (id: number, name: string) => `${id}-${name}`;

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Write bytes to `path` whole or not at all: a temp file, then a rename. */
export async function writeWhole(path: string, bytes: Uint8Array) {
  await mkdir(join(path, ".."), { recursive: true });
  const temp = `${path}.part`;
  await writeFile(temp, bytes, { mode: 0o644 });
  try {
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** A file uploaded but never sent is deleted after this long. */
export const PENDING_MS = 24 * 60 * 60 * 1000;

/** Delete files uploaded and never sent (#182), rows and bytes; returns how many. */
export async function sweepPendingFiles(
  store: {
    repos: {
      conversationFiles: {
        sweepPending(before: string): { id: number; name: string }[];
      };
    };
  },
  workDir: string,
  at = Date.now(),
): Promise<number> {
  const stale = store.repos.conversationFiles.sweepPending(
    new Date(at - PENDING_MS).toISOString(),
  );
  for (const file of stale)
    await rm(join(filesDir(workDir), fileName(file.id, file.name)), {
      force: true,
    });
  return stale.length;
}

/**
 * Delete pending files that no message will name any more, rows and bytes
 * (#237); one a message has claimed stays.
 */
export async function discardPending(
  store: {
    repos: {
      conversationFiles: {
        deletePending(ids: readonly number[]): { id: number; name: string }[];
      };
    };
  },
  workDir: string,
  ids: readonly number[],
): Promise<void> {
  for (const file of store.repos.conversationFiles.deletePending(ids))
    await rm(join(filesDir(workDir), fileName(file.id, file.name)), {
      force: true,
    });
}

/** What a pending file's store needs: its repository. */
interface FileStore {
  repos: {
    conversationFiles: {
      addPending(file: {
        name: string;
        kind: FileKind;
        mime: string;
        bytes: number;
        sha256: string;
        source: "web" | "slack" | "telegram";
      }): {
        id: number;
        name: string;
        kind: FileKind;
        mime: string;
        bytes: number;
      };
      sweepPending(before: string): unknown;
    };
  };
}

/**
 * Check a file by its content and keep it, pending until a message names it
 * (#182); the web upload and the chat bridges store files through this.
 */
export async function storePending(
  store: FileStore,
  workDir: string,
  file: {
    name: string;
    bytes: Uint8Array;
    source: "web" | "slack" | "telegram";
  },
): Promise<
  | { id: number; name: string; kind: FileKind; mime: string; bytes: number }
  | { refused: string }
> {
  const name = cleanName(file.name);
  const kind = classify(name, file.bytes);
  if ("refused" in kind) return { refused: `${name}: ${kind.refused}.` };
  const row = store.repos.conversationFiles.addPending({
    name,
    kind: kind.kind,
    mime: kind.mime,
    bytes: file.bytes.byteLength,
    sha256: sha256(file.bytes),
    source: file.source,
  });
  await writeWhole(join(filesDir(workDir), fileName(row.id, name)), file.bytes);
  return row;
}

/** Where a Work Item's agents find its files, read-only, in their workspace (slice 3). */
export const ATTACHMENTS_DIR = ".nakara-attachments";

/** Where a Work Item keeps its copies: its internal folder, never agent-writable. */
export const itemFilesDir = (internal: string) => join(internal, "attachments");

/**
 * Replace `dir` with a read-only copy of a Work Item's files, as
 * stageEvidence does: exclusive creates, so a planted link fails the
 * staging instead of being followed. Returns the staged paths.
 */
export async function stageAttachments(
  files: readonly { file_id: number; name: string }[],
  from: string,
  dir: string,
): Promise<string[]> {
  await rm(dir, { recursive: true, force: true });
  if (!files.length) return [];
  await mkdir(dir);
  const staged: string[] = [];
  for (const f of files) {
    const to = join(dir, fileName(f.file_id, f.name));
    await copyFile(
      join(from, fileName(f.file_id, f.name)),
      to,
      constants.COPYFILE_EXCL,
    );
    await chmod(to, 0o444);
    staged.push(to);
  }
  return staged;
}
