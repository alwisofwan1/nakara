// What the Markdown view works out from text before it draws it.

/** A GitHub link worth a short name: `nakara#266` for its pull request. */
export interface GithubRef {
  kind: "pull" | "issue" | "commit";
  label: string;
}

const GITHUB_REF =
  /^https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/(pull|issues|commit)\/(\w+)\/?(?:[?#].*)?$/;

export function githubRef(url: string): GithubRef | null {
  const [, repo, path, id] = GITHUB_REF.exec(url) ?? [];
  if (!repo || !path || !id) return null;
  if (path === "commit")
    return /^[0-9a-f]{7,40}$/.test(id)
      ? { kind: "commit", label: `${repo}@${id.slice(0, 7)}` }
      : null;
  if (!/^\d+$/.test(id)) return null;
  return { kind: path === "pull" ? "pull" : "issue", label: `${repo}#${id}` };
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// Starts that may belong to the block before the blank line: an indented
// line, a list item (its list goes on), or raw HTML.
const CONTINUES = /^(?:\s|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|<)/;
// A definition may serve links in any other block.
const DEFINITION = /^ {0,3}\[[^\]]+\]:/m;

/**
 * Markdown cut at blank lines where each part draws the same alone, so a
 * streamed answer parses only its last part again. Text that cannot be cut
 * safely comes back whole.
 */
export function markdownBlocks(text: string): string[] {
  if (DEFINITION.test(text)) return [text];
  const blocks: string[] = [];
  let block: string[] = [];
  let fence: string | null = null;
  let blank = false;
  for (const line of text.split("\n")) {
    if (!fence && blank && line.trim() && !CONTINUES.test(line)) {
      blocks.push(block.join("\n"));
      block = [];
    }
    const [, marks, rest] = FENCE.exec(line) ?? [];
    if (marks) {
      if (!fence) fence = marks;
      else if (
        marks[0] === fence[0] &&
        marks.length >= fence.length &&
        !rest?.trim()
      )
        fence = null;
    }
    block.push(line);
    blank = !line.trim();
  }
  blocks.push(block.join("\n"));
  return blocks.filter((part) => part.trim());
}

/** Text cut into plain parts (even) and URLs (odd), each URL without the punctuation after it. */
export function splitUrls(text: string): string[] {
  const parts = [""];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>]+/g)) {
    let url = match[0].replace(/[.,:;!?'"*]+$/, "");
    // A closing bracket is the sentence's unless the URL opened it.
    while (url.endsWith(")") && url.split(")").length > url.split("(").length)
      url = url.slice(0, -1).replace(/[.,:;!?'"*]+$/, "");
    parts[parts.length - 1] = text.slice(last, match.index);
    parts.push(url, "");
    last = match.index + url.length;
  }
  parts[parts.length - 1] = text.slice(last);
  return parts;
}
