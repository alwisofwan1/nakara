// Files in a message being written (#182): the pure parts of the composer's
// attachments, kept apart so they are tested without a browser.

/** A message carries at most this many files (as the server). */
export const FILES_PER_MESSAGE = 10;
/** A file is at most this large (as the server). */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;

/** A file in the composer: uploading, uploaded (with its id), or refused. */
export type Attachment = {
  key: string;
  name: string;
  bytes: number;
  /** A local preview of an image while it is in the composer. */
  preview: string | null;
} & (
  | { state: "uploading" }
  | { state: "ready"; id: number }
  | { state: "refused"; reason: string }
);

/** "240 KB", "1.2 MB": a file's size as a chip shows it. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Why a file is refused before it is sent, or null: what the browser can tell
 * (too many, too large, an empty file); the server checks the content.
 */
export function refusedBefore(
  file: { name: string; size: number },
  inComposer: number,
): string | null {
  if (inComposer >= FILES_PER_MESSAGE)
    return `A message carries at most ${FILES_PER_MESSAGE} files.`;
  if (file.size === 0) return `${file.name}: the file is empty.`;
  if (file.size > FILE_MAX_BYTES)
    return `${file.name}: it is larger than ${FILE_MAX_BYTES / 1024 / 1024} MB.`;
  return null;
}

/** A pasted image has no useful name ("image.png"): name it by the time it was pasted. */
export function pastedName(file: { name: string; type: string }, at: Date) {
  if (file.name && file.name !== "image.png") return file.name;
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Pasted ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}.${ext}`;
}

/** Whether the composer can send: no upload going, and text or a file. */
export function canSendWith(text: string, files: readonly Attachment[]) {
  if (files.some((f) => f.state === "uploading")) return false;
  return text.trim() !== "" || files.some((f) => f.state === "ready");
}

/** The ids a message sends: the uploaded files, in the order they came. */
export const readyIds = (files: readonly Attachment[]) =>
  files.flatMap((f) => (f.state === "ready" ? [f.id] : []));
