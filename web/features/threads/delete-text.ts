import type {
  DeleteArchivedDto,
  DeletePreviewDto,
} from "../../../src/web/api.ts";
import type { DeleteAllResult } from "../../lib/api";
import { plural } from "../../lib/format";

/** What a permanent delete covers (#237): one Conversation, or the archive of a factory or Home (null). */
export type DeleteScope = { id: number } | { slug: string | null };

/** Shown where a deleted Conversation was, or an unknown one would be. */
export const GONE = "This Conversation was deleted or does not exist.";

const usd = (amount: number) =>
  amount < 0.005 ? "less than $0.01" : `$${amount.toFixed(2)}`;

export const scopeName = (slug: string | null) =>
  slug === null ? "Home" : `#${slug}`;

const BACKUPS =
  "Database backups made before now still hold the messages. Scheduled backups are replaced over time. Snapshots made before an upgrade or a factory delete stay until you remove them.";

/**
 * The confirmation, a paragraph each; only the first and the backup line
 * always show. Busy Conversations are not deleted: the preview's totals leave
 * them out, and they have a line of their own.
 */
export function deleteLines(
  scope: DeleteScope,
  preview: DeletePreviewDto,
): string[] {
  const { conversations, messages, files, workItems, spentToday } = preview;
  const all = "slug" in scope;
  const busy = conversations.filter((c) => c.busy).length;
  const free = conversations.length - busy;
  const skipped = `${plural(busy, "Conversation")} ${busy === 1 ? "is" : "are"} busy and will be skipped.`;
  if (!free)
    return all
      ? [
          `Nothing in the archive of ${scopeName(scope.slug)} can be deleted now.`,
          BACKUPS,
          skipped,
        ]
      : [`“${conversations[0]?.title ?? ""}” cannot be deleted now.`, BACKUPS];
  const one = free === 1;
  const them = one ? "it" : "them";
  const held = `${plural(messages, "message")}${files ? ` and ${plural(files, "file")}` : ""}`;
  const subject = all
    ? `${plural(free, "archived Conversation")} of ${scopeName(scope.slug)}`
    : `“${conversations[0]?.title ?? ""}”`;
  const lines = [
    `${subject} will be deleted with ${one ? "its" : "their"} ${held}, and the Foreman's logs and sessions for ${them}. ${all ? "This includes Conversations that Nakara archived automatically. " : ""}This cannot be undone.`,
  ];
  if (workItems)
    lines.push(
      `${plural(workItems, "Work Item")} made from ${them} ${workItems === 1 ? "stays, with its" : "stay, with their"} own copies of the files and the transcript.`,
    );
  if (spentToday.length) {
    const total = spentToday.reduce((sum, f) => sum + f.usd, 0);
    const each = spentToday
      .map((f) => `#${f.factory} ${usd(f.usd)}`)
      .join(", ");
    lines.push(
      `Today's recorded spend drops by ${usd(total)}${spentToday.length > 1 ? ` (${each})` : ""}. The Daily Budget then allows that much more today.`,
    );
  }
  if (preview.chat)
    lines.push("Messages already in Slack or Telegram stay there.");
  lines.push(BACKUPS);
  if (busy) lines.push(skipped);
  return lines;
}

type Skipped = DeleteArchivedDto["skipped"][number]["reason"];
const REASONS: Record<Skipped, (n: number) => string> = {
  not_archived: (n) => `${n} ${n === 1 ? "is" : "are"} back in the feed`,
  changed: (n) => `${n} got a new message`,
  rearchived: (n) =>
    `${n} ${n === 1 ? "was" : "were"} brought back and archived again`,
  out_of_scope: (n) => `${n} ${n === 1 ? "is" : "are"} not in this archive`,
  busy: (n) => `${n} ${n === 1 ? "is" : "are"} busy`,
  not_found: (n) => `${n} ${n === 1 ? "was" : "were"} already deleted`,
  error: (n) => `${n} failed; see the log`,
};

/** What a bulk delete did, for its toast; what is not known is said apart from what was never tried. */
export function deleteResult({
  deleted,
  skipped,
  unknown,
  untried,
}: DeleteAllResult): {
  title: string;
  description?: string;
} {
  const title = `${plural(deleted.length, "Conversation")} deleted${skipped.length ? `, ${skipped.length} skipped` : ""}`;
  const counts = (Object.keys(REASONS) as Skipped[]).flatMap((reason) => {
    const n = skipped.filter((s) => s.reason === reason).length;
    return n ? [REASONS[reason](n)] : [];
  });
  const details = [
    ...(unknown.length
      ? [
          `No answer came for ${unknown.length} more: they may be deleted. The list shows what is left.`,
        ]
      : []),
    ...(untried.length
      ? [
          `${untried.length} ${untried.length === 1 ? "was" : "were"} not tried.`,
        ]
      : []),
    ...(counts.length ? [`Skipped: ${counts.join(", ")}.`] : []),
  ];
  return details.length ? { title, description: details.join(" ") } : { title };
}
