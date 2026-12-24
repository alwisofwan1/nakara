// Earlier Conversations as the Foreman searches them (#184): a plain word
// search over the index the runner writes into the turn folder. Pure, so it
// is tested without a server.

/** One Conversation the Foreman may read, as the index holds it. */
export interface IndexedConversation {
  id: number;
  title: string;
  /** Its factory's slug; null for Home. */
  factory: string | null;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  /** The Work Items made from it. */
  workItems: number[];
  /** Its messages as text, oldest first, cut to its newest end. */
  transcript: string;
}

export interface SearchArgs {
  query?: string;
  /** Only Conversations active before / after this ISO date or time. */
  before?: string;
  after?: string;
  /** Only archived ones, or only those not archived. */
  archived?: boolean;
  limit?: number;
}

export interface SearchHit {
  id: number;
  ref: string;
  title: string;
  factory: string | null;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  workItems: number[];
  /** The lines that matched, cut short; none without a query. */
  matches: string[];
}

/** Lower case, accents dropped: "Café" and "cafe" match. */
export const fold = (text: string) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

const words = (query: string) =>
  fold(query)
    .split(/[^\p{L}\p{N}#]+/u)
    .filter((w) => w.length > 1);

const SNIPPET = 160;
const SNIPPETS = 3;

/** A line cut around its first match. */
function snippet(line: string, at: number): string {
  if (line.length <= SNIPPET) return line;
  const start = Math.max(0, Math.min(at - 40, line.length - SNIPPET));
  return `${start > 0 ? "…" : ""}${line.slice(start, start + SNIPPET).trim()}${start + SNIPPET < line.length ? "…" : ""}`;
}

/**
 * The Conversations matching every word of `query` (case and accents
 * ignored), ranked by words in the title, then by matching lines, then by
 * recency; with no query, the latest ones. `before`/`after` bound the last
 * activity.
 */
export function searchConversations(
  index: readonly IndexedConversation[],
  { query, before, after, archived, limit = 10 }: SearchArgs,
): SearchHit[] {
  const wanted = words(query ?? "");
  const ranked: { hit: SearchHit; title: number; lines: number }[] = [];
  for (const c of index) {
    if (after && c.updatedAt < after) continue;
    if (before && c.updatedAt >= before) continue;
    if (archived !== undefined && c.archived !== archived) continue;
    const title = fold(c.title);
    const body = fold(c.transcript);
    if (!wanted.every((w) => title.includes(w) || body.includes(w))) continue;
    const lines = wanted.length
      ? c.transcript
          .split("\n")
          .map((line) => ({ line, folded: fold(line) }))
          .filter(({ folded }) => wanted.some((w) => folded.includes(w)))
      : [];
    ranked.push({
      title: wanted.filter((w) => title.includes(w)).length,
      lines: lines.length,
      hit: {
        id: c.id,
        ref: `c#${c.id}`,
        title: c.title,
        factory: c.factory,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        archived: c.archived,
        workItems: c.workItems,
        matches: lines
          .slice(0, SNIPPETS)
          .map(({ line, folded }) =>
            snippet(
              line,
              Math.min(
                ...wanted.map((w) => folded.indexOf(w)).filter((i) => i >= 0),
              ),
            ),
          ),
      },
    });
  }
  ranked.sort(
    (a, b) =>
      b.title - a.title ||
      Math.sign(b.lines) - Math.sign(a.lines) ||
      b.hit.updatedAt.localeCompare(a.hit.updatedAt),
  );
  return ranked.slice(0, Math.max(1, Math.min(limit, 200))).map((r) => r.hit);
}
