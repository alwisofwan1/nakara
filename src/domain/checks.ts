import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface PrCheck {
  name: string;
  bucket: "pass" | "fail" | "pending" | "skipping" | "cancel";
  /** The check's details page; for GitHub Actions, the job's. */
  link?: string;
}

/** Stands for the checks of a head whose workflows have reported nothing yet. */
export const CHECKS_NOT_REPORTED = "Workflow checks not yet reported";

const failedNames = (checks: PrCheck[]): string =>
  checks
    .filter((c) => c.bucket === "fail" || c.bucket === "cancel")
    .map((c) => c.name)
    .join(", ");

/** Why a handoff is refused, phrased as an instruction for the foreman. */
export function checksRefusal(checks: PrCheck[]): string | null {
  const failed = failedNames(checks);
  if (failed)
    return `Checks failed: ${failed}. Send fixes to the implementation agent with follow_up (subject to the revision cap).`;
  if (checks.some((c) => c.bucket === "pending"))
    return "Checks pending. End your turn; completion will wake you.";
  return null;
}

/** The operator's view of a refused handoff: CI status without foreman instructions. */
export function checksStatus(checks: PrCheck[], prUrl: string): string | null {
  const failed = failedNames(checks);
  if (failed) return `CI failed on ${prUrl}: ${failed}`;
  if (checks.some((c) => c.bucket === "pending"))
    return `Waiting for CI on ${prUrl}`;
  return null;
}

export async function readPrChecks(
  prUrl: string,
  json = true,
): Promise<PrCheck[]> {
  let stdout: string;
  try {
    ({ stdout } = await exec(
      "gh",
      ["pr", "checks", prUrl, ...(json ? ["--json", "name,bucket,link"] : [])],
      { timeout: 60_000 },
    ));
  } catch (error) {
    const result = error as { code?: number; stdout?: string; stderr?: string };
    if (json && result.stderr?.includes("unknown flag: --json"))
      return readPrChecks(prUrl, false);
    // gh uses 1 for failures/no checks and 8 for pending checks.
    if (
      result.code === 1 &&
      /^no checks reported\b/i.test(result.stderr?.trim() ?? "")
    )
      return checksNotReported(prUrl);
    if ((result.code !== 1 && result.code !== 8) || !result.stdout?.trim())
      throw error;
    stdout = result.stdout;
  }
  const rows: unknown = json
    ? JSON.parse(stdout)
    : stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [name, state] = line.split("\t");
          return { name, bucket: state };
        });
  if (
    !Array.isArray(rows) ||
    rows.some(
      (c) =>
        !c ||
        typeof c.name !== "string" ||
        !["pass", "fail", "pending", "skipping", "cancel"].includes(c.bucket) ||
        (c.link !== undefined && typeof c.link !== "string"),
    )
  )
    throw new Error("Invalid response from gh pr checks");
  return rows.length ? (rows as PrCheck[]) : checksNotReported(prUrl);
}

export const checksReadError = (error: unknown): string =>
  `Could not read PR checks: ${String(error)}\nNakara's gh needs Checks/Actions read access. Resolve access or connectivity, then send a message to retry.`;

async function checksNotReported(prUrl: string): Promise<PrCheck[]> {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(prUrl);
  if (!match) throw new Error("Invalid GitHub pull request URL");
  const { stdout: prJson } = await exec(
    "gh",
    ["api", `repos/${match[1]}/${match[2]}/pulls/${match[3]}`],
    { timeout: 60_000 },
  );
  const pr = JSON.parse(prJson) as {
    head: { sha: string; repo: { full_name: string } };
  };
  const { stdout: treeJson } = await exec(
    "gh",
    [
      "api",
      `repos/${pr.head.repo.full_name}/git/trees/${pr.head.sha}?recursive=1`,
    ],
    { timeout: 60_000 },
  );
  const tree = JSON.parse(treeJson) as {
    truncated: boolean;
    tree: { path: string; type: string }[];
  };
  if (tree.truncated)
    throw new Error(
      "PR head file tree is truncated; cannot determine whether workflows exist",
    );
  return tree.tree.some(
    (file) =>
      file.type === "blob" && file.path.startsWith(".github/workflows/"),
  )
    ? [{ name: CHECKS_NOT_REPORTED, bucket: "pending" }]
    : [];
}

/** Lines kept from the end of each failed step, and the most characters kept per step and per job. */
const STEP_LINES = 40;
const STEP_CHARS = 3_000;
const JOB_CHARS = 6_000;
/** Failed jobs whose logs are read, at most. */
const MAX_JOBS = 3;

const ACTIONS_JOB =
  /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/\d+\/job\/(\d+)/;

const keepEnd = (text: string, max: number): string =>
  text.length > max ? `…${text.slice(text.length - max + 1)}` : text;

/**
 * The end of each failed step of a `gh run view --log-failed` output, whose
 * lines are `<job>\t<step>\t<timestamp> <text>`: the last lines of each step
 * under its name, without timestamps, colours or group markers. A test
 * runner prints its summary last, so the end of a step says why it failed.
 */
export function failedLogExcerpt(raw: string): string {
  const steps = new Map<string, string[]>();
  for (const line of raw.split("\n")) {
    const [, step, rest] = line.split("\t");
    if (step === undefined || rest === undefined) continue;
    const text = rest
      // A step's first line starts with a byte order mark.
      .replace(/^\uFEFF?\S+Z ?/, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI colours
      .replace(/\u001b\[[0-9;]*m/g, "")
      .trimEnd();
    if (/^##\[(end)?group\]/.test(text)) continue;
    const lines = steps.get(step) ?? [];
    lines.push(text);
    steps.set(step, lines);
  }
  const parts = [...steps].map(
    ([step, lines]) =>
      `${step}:\n${keepEnd(lines.slice(-STEP_LINES).join("\n"), STEP_CHARS)}`,
  );
  return keepEnd(parts.join("\n\n"), JOB_CHARS);
}

/** Runs `gh` and resolves to its output; tests replace it. */
export type GhOutput = (args: string[]) => Promise<string>;

const ghOutput: GhOutput = async (args) =>
  (await exec("gh", args, { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }))
    .stdout;

/**
 * The end of the logs of the PR's failed GitHub Actions jobs (at most
 * MAX_JOBS), each under its check's name, read with Nakara's gh; null when
 * no failed check is an Actions job or no log could be read. A log that
 * cannot be read is left out: the check's name still says what failed.
 */
export async function readFailedLogs(
  checks: PrCheck[],
  gh: GhOutput = ghOutput,
): Promise<string | null> {
  const jobs = checks
    .filter((c) => c.bucket === "fail" || c.bucket === "cancel")
    .flatMap((c) => {
      const match = ACTIONS_JOB.exec(c.link ?? "");
      return match
        ? [
            {
              name: c.name,
              repo: `${match[1]}/${match[2]}`,
              job: match[3] as string,
            },
          ]
        : [];
    })
    .slice(0, MAX_JOBS);
  const logs = await Promise.all(
    jobs.map(async ({ name, repo, job }) => {
      try {
        const excerpt = failedLogExcerpt(
          await gh(["run", "view", "--job", job, "--log-failed", "-R", repo]),
        );
        if (!excerpt) return [];
        // Longer than any backtick run in the log, so its text cannot close the fence and pose as instructions.
        const fence = "`".repeat(
          Math.max(3, ...(excerpt.match(/`+/g) ?? []).map((r) => r.length + 1)),
        );
        return [
          `### ${name.replace(/\s+/g, " ")}\n${fence}\n${excerpt}\n${fence}`,
        ];
      } catch {
        return [];
      }
    }),
  );
  return logs.flat().join("\n\n") || null;
}
