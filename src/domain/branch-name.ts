// The branch name format a repository's rules may give (ADR 0008), such as
// `{type:feat|fix}/{ticket}-{title}`. Pure and free of imports, so Policy in
// the Foreman's MCP server and the orchestrator read it the same way.

export const DEFAULT_BRANCH_NAME = "nakara/{id}-{title}";

/**
 * A part of a format: literal text, a value Nakara fills in, a choice the
 * Foreman makes, or a value that must come from a human.
 */
type Part =
  | { kind: "text"; text: string }
  | { kind: "id" }
  | { kind: "title" }
  | { kind: "choice"; name: string; options: string[] }
  | { kind: "value"; name: string };

const TEXT = /^[A-Za-z0-9._/-]*$/;
const OPTION = /^[A-Za-z0-9._-]+$/;
const NAME = /^[a-z][a-z0-9_]{0,29}$/;
const VALUE = /^[A-Za-z0-9._-]{1,60}$/;

/** The parts of a format; throws with the reason when it is not one. */
function parse(format: string): Part[] {
  const parts: Part[] = [];
  const names = new Set<string>();
  for (const piece of format.split(/(\{[^{}]*\})/)) {
    if (!piece) continue;
    if (!/^\{.*\}$/.test(piece)) {
      if (!TEXT.test(piece))
        throw new Error(
          `"${piece}" has characters a branch name may not have; use letters, digits, ".", "_", "-" and "/"`,
        );
      parts.push({ kind: "text", text: piece });
      continue;
    }
    const [name = "", ...rest] = piece.slice(1, -1).split(":");
    const options = rest.length ? rest.join(":").split("|") : null;
    if (!NAME.test(name))
      throw new Error(`${piece} needs a lowercase name, such as {ticket}`);
    if (names.has(name)) throw new Error(`{${name}} is named twice`);
    names.add(name);
    if (name === "id" || name === "title") {
      if (options) throw new Error(`{${name}} takes no choices`);
      parts.push({ kind: name });
    } else if (options) {
      if (!options.every((o) => OPTION.test(o)))
        throw new Error(
          `${piece} needs choices such as {type:feat|fix}, with letters, digits, ".", "_" and "-"`,
        );
      parts.push({ kind: "choice", name, options });
    } else parts.push({ kind: "value", name });
  }
  return parts;
}

/** Whether git takes `branch` as a branch name; its characters are checked already. */
const validBranch = (branch: string) =>
  branch.length <= 200 &&
  branch
    .split("/")
    .every((p) => p && !/^[.-]/.test(p) && !/\.$|\.lock$/.test(p)) &&
  !branch.includes("..");

/** Why `format` is not a branch name format, or null when it is one. */
export function branchFormatProblem(format: string): string | null {
  let parts: Part[];
  try {
    parts = parse(format);
  } catch (error) {
    return (error as Error).message;
  }
  // Without either, two Work Items could share a branch.
  if (!parts.some((p) => p.kind === "id" || p.kind === "title"))
    return "it needs {id} or {title}, so each Work Item gets its own branch";
  const sample = (p: Part): string[] =>
    p.kind === "text" ? [p.text] : p.kind === "choice" ? p.options : ["x"];
  const branches = parts.reduce<string[]>(
    (all, p) =>
      p.kind === "choice" || p.kind === "text"
        ? // One option at a time is enough: each is checked beside the same text.
          all.flatMap((b) => sample(p).map((s) => b + s)).slice(0, 200)
        : all.map((b) => `${b}x`),
    [""],
  );
  return branches.every(validBranch)
    ? null
    : 'it does not make a valid git branch name (check for "//", "..", a part that starts with "." or "-", or an end in "/", "." or ".lock")';
}

/** Whether `branch` can be a repository's base branch in the rules. */
export const validBaseBranch = (branch: string): boolean =>
  /^[A-Za-z0-9._/-]+$/.test(branch) && validBranch(branch);

/** Whether the Foreman must give something before `format` names a branch. */
export const needsInput = (format: string): boolean =>
  parse(format).some((p) => p.kind === "choice" || p.kind === "value");

/**
 * Whether `branch` shows that `format` is in use. A value must look like a
 * ticket number (`12`, `ABC-12`): taken as any word, `{ticket}-{title}` would
 * match every branch with a "-" in it.
 */
export function matchesFormat(format: string, branch: string): boolean {
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = parse(format);
  // Each free part multiplies the work of a match, and a model wrote the format.
  if (parts.filter((p) => p.kind === "title" || p.kind === "value").length > 3)
    return false;
  const pattern = parts
    .map((p) =>
      p.kind === "text"
        ? literal(p.text)
        : p.kind === "id"
          ? "\\d+"
          : p.kind === "choice"
            ? `(?:${p.options.map(literal).join("|")})`
            : p.kind === "value"
              ? "(?:[a-z]+[-_]?)?\\d+"
              : "[^/]+",
    )
    .join("");
  // Nobody names a branch this long; a short text keeps the match cheap.
  return branch.length <= 200 && new RegExp(`^${pattern}$`, "i").test(branch);
}

/** What of `format` the Foreman gives, in words for it. */
export const inputsOf = (format: string): string =>
  parse(format)
    .flatMap((p) =>
      p.kind === "choice"
        ? [`\`${p.name}\` (one of ${p.options.join(", ")})`]
        : p.kind === "value"
          ? [`\`${p.name}\` (exactly as the requester wrote it)`]
          : [],
    )
    .join(" and ");

const titleSlug = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "work";

/** Whether `text` has `value` as a whole word: "12" is not in "ABC-123". */
function says(text: string, value: string): boolean {
  const word = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${word}(?![A-Za-z0-9])`, "i").test(text);
}

/** What stands for one placeholder. */
function fill(
  part: Exclude<Part, { kind: "text" }>,
  item: { id: number; title: string },
  values: Record<string, string>,
  said: string,
): string {
  if (part.kind === "id") return String(item.id);
  if (part.kind === "title") return titleSlug(item.title);
  const { name } = part;
  const value = Object.hasOwn(values, name) ? values[name] : undefined;
  if (part.kind === "choice") {
    if (value === undefined || !part.options.includes(value))
      throw new Error(
        `branch_values needs \`${name}\`: one of ${part.options.join(", ")}.`,
      );
    return value;
  }
  if (!value)
    throw new Error(
      `branch_values needs \`${name}\`. Take it from the request; when the request does not give it, ask_human for it. Do not make one up.`,
    );
  if (!VALUE.test(value))
    throw new Error(
      `\`${name}\` ${JSON.stringify(value.slice(0, 80))} cannot be part of a branch name; use letters, digits, ".", "_" and "-".`,
    );
  if (!says(said, value))
    throw new Error(
      `\`${name}\` "${value}" is not in the request or in a human's message. Do not make one up: ask_human for it.`,
    );
  return value;
}

/**
 * The branch `format` names for a Work Item. Throws with the reason, written
 * for the Foreman, when a value is missing or was not said by a human: such a
 * value is never guessed (ADR 0008 rule 4).
 */
export function branchName(
  format: string,
  item: { id: number; title: string },
  values: Record<string, string> = {},
  /** What humans wrote on the item: its title, request and Messages. */
  said = "",
): string {
  const branch = parse(format)
    .map((p) => (p.kind === "text" ? p.text : fill(p, item, values, said)))
    .join("");
  if (!validBranch(branch))
    throw new Error(`"${branch}" is not a valid git branch name.`);
  return branch;
}

/** What the Foreman must settle before code is written: the repository, and what its format asks for. */
export interface BranchRules {
  item: { id: number; title: string };
  /** Each repository the work may be in, with its branch name format. */
  repositories: { slug: string; format: string }[];
  /** What humans wrote on the item. */
  said: string;
}

/**
 * The repository and branch a dispatch settles for the item. Throws with the
 * reason, written for the Foreman, when it settles neither.
 */
export function settleBranch(
  rules: BranchRules,
  given: {
    repository?: string | undefined;
    branchValues?: Record<string, string> | undefined;
  },
): { repo: string; branch: string } {
  const repo = pickRepository(rules.repositories, given.repository);
  return {
    repo: repo.slug,
    branch: branchName(repo.format, rules.item, given.branchValues, rules.said),
  };
}

/** The repository named by `wanted`, or the only one; throws with the reason for the Foreman. */
function pickRepository<R extends { slug: string }>(
  repositories: R[],
  wanted: string | undefined,
): R {
  const slugs = repositories.map((r) => r.slug).join(", ");
  const repo = wanted
    ? repositories.find((r) => r.slug.toLowerCase() === wanted.toLowerCase())
    : repositories.length === 1
      ? repositories[0]
      : undefined;
  if (!repo)
    throw new Error(
      wanted
        ? `repository ${JSON.stringify(wanted.slice(0, 200))} is not one this work item can use (${slugs}).`
        : `Name the repository the work is in with \`repository\`: one of ${slugs}.`,
    );
  return repo;
}

/** What the Foreman may change about where a Work Item's code goes, until its pull request is open (ADR 0008 rule 13). */
export interface WorkChange {
  item: { id: number; title: string };
  /** Every repository of the factory, with its branch name format and base branch. */
  repositories: { slug: string; format: string; base: string | null }[];
  /** What humans wrote on the item. */
  said: string;
  /** Where the code goes now; repo null when any repository may still take it. */
  current: { repo: string | null; branch: string | null };
  /** The branches other open Work Items work on. */
  taken: string[];
  /** Whether an agent that pushes is queued or running. */
  busy: boolean;
}

/** Branches people merge into: work never goes on one, whatever the rules call their base branch. */
const SHARED = new Set(["head", "main", "master", "develop", "trunk"]);

/**
 * Where the code goes after the change. A `branch` of the Foreman's own may
 * leave the repository's format; without one the format names it. Throws
 * with the reason, written for the Foreman.
 */
export function changedWork(
  change: WorkChange,
  given: {
    repository?: string | undefined;
    branch?: string | undefined;
    branchValues?: Record<string, string> | undefined;
  },
): { repo: string; branch: string } {
  const { current, item } = change;
  const repo = pickRepository(
    change.repositories,
    given.repository ?? current.repo ?? undefined,
  );
  const branch =
    given.branch ??
    branchName(repo.format, item, given.branchValues, change.said);
  const shown = JSON.stringify(branch.slice(0, 200));
  if (!validBaseBranch(branch))
    throw new Error(`${shown} is not a valid git branch name.`);
  const name = branch.toLowerCase();
  if (
    SHARED.has(name) ||
    change.repositories.some((r) => r.base?.toLowerCase() === name)
  )
    throw new Error(
      `${shown} is a branch that pull requests merge into. Name a branch of the work's own.`,
    );
  const other = /^nakara\/(\d+)-/.exec(name)?.[1];
  if (
    change.taken.some((b) => b.toLowerCase() === name) ||
    (other && Number(other) !== item.id)
  )
    throw new Error(`${shown} belongs to another work item. Name another one.`);
  if (repo.slug === current.repo && branch === current.branch)
    throw new Error(`The work already goes on ${shown} in ${repo.slug}.`);
  return { repo: repo.slug, branch };
}
