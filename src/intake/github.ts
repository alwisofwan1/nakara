// GitHub intake by polling through `gh` (inbound traffic only reaches this VPS
// through Cloudflare Tunnel, so webhooks are not assumed). Delivers:
// - github/issue_labeled: open issues carrying a trigger label become work items
//   of the factory whose trigger matched (by default its repositories and
//   its factory:<alias> label)
// - pull_request_merged / pull_request_closed for every factory PR
// - pr_feedback: reviews and comments on an open factory PR by people with
//   write access (orchestrator/pr-feedback.ts)
// - github/workflow_run_completed: a completed Actions run that matches the
//   trigger's filters becomes a work item (workflow-runs.ts)
import { filterList } from "../definition/load.ts";
import type { Factory } from "../orchestrator/factory.ts";
import { PrFeedbackPoller } from "../orchestrator/pr-feedback.ts";
import {
  ghListPullRequests,
  type ListPullRequests,
} from "../orchestrator/open-pull-requests.ts";
import { PullRequestGate } from "../orchestrator/pull-request-gate.ts";
import { automationFired } from "./schedule.ts";
import {
  type GithubQuota,
  QUOTA,
  quotaLow,
  readGithubQuota,
} from "./github-quota.ts";
import type { GithubApp } from "./github-app.ts";
import { repoOfPr, sweepPullRequests } from "./pull-request-sweep.ts";
import { run } from "../runner/workspace.ts";
import { hasWriteAccess } from "../runner/write-access.ts";
import {
  DEFAULT_CONCLUSIONS,
  DEFAULT_EVENTS,
  GH_WORKFLOW_RUNS,
  type RunCursor,
  runRef,
  runsKey,
  selectRuns,
  type WorkflowRunIO,
  workflowPrefix,
  workflowRunWork,
} from "./workflow-runs.ts";

interface Issue {
  number: number;
  title: string;
  body: string;
  url: string;
  author: { login: string } | null;
}

const FACTORY_ISSUE = /<!-- nakara-item: \d+ -->/;

/** The last application of the label: who applied it, and when. */
interface Labeling {
  login: string;
  at: string;
}

/**
 * Who last applied the label: the Requester, who chose to use the factory.
 * Null when the events cannot be read or name no one, so the caller refuses
 * the issue: an issue author never stands in for the labeler.
 */
async function labeler(
  repo: string,
  issue: number,
  label: string,
): Promise<Labeling | null> {
  try {
    const out = await run(
      "gh",
      [
        "api",
        "--paginate",
        `repos/${repo}/issues/${issue}/events?per_page=100`,
        "--jq",
        '.[] | select(.event == "labeled") | "\\(.label.name)\\t\\(.actor.login // "")\\t\\(.created_at)"',
      ],
      undefined,
      60_000,
    );
    // GitHub label names compare case-insensitively.
    const last = out
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([name]) => name?.toLowerCase() === label.toLowerCase())
      .at(-1);
    return last?.[1] ? { login: last[1], at: last[2] ?? "" } : null;
  } catch {
    return null;
  }
}

/** One edit of an issue body, as GitHub keeps it. */
interface BodyEdit {
  login: string | null;
  at: string;
  diff: string | null;
}

/** The edits of an issue body made after `since`; throws when GitHub cannot be read. */
async function editsAfter(
  repo: string,
  issue: number,
  since: string,
): Promise<BodyEdit[]> {
  const [owner = "", name = ""] = repo.split("/");
  const out = await run(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      "query=query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { userContentEdits(first: 50) { nodes { createdAt diff editor { login } } } } } }",
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${issue}`,
      "--jq",
      ".data.repository.issue.userContentEdits.nodes",
    ],
    undefined,
    60_000,
  );
  const nodes = JSON.parse(out || "[]") as {
    createdAt: string;
    diff: string | null;
    editor: { login: string } | null;
  }[];
  return nodes
    .filter((n) => n.createdAt > since)
    .map((n) => ({
      login: n.editor?.login ?? null,
      at: n.createdAt,
      diff: n.diff,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The Message that shows a Requester what changed in the request after labelling. */
function editNote(edits: BodyEdit[]): string {
  const shown = edits
    .map(
      (e) =>
        `Edited by @${e.login ?? "a deleted user"} at ${e.at}:\n${(e.diff ?? "(GitHub kept no diff of this edit)").slice(0, 2000)}`,
    )
    .join("\n\n");
  return `The request was changed by its Reporter after the label was applied. The item uses the edited text, so review the spec knowing it changed.\n\n${shown}`;
}

/** A webhook's wake polls after this long without another (#187). */
export const WAKE_QUIET_MS = 5000;

export class GithubPoller {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  get lastPoll(): { at: string; error: string | null } | null {
    const value = this.factory.store.getKv("github:lastPoll");
    return value ? JSON.parse(value) : null;
  }

  set lastPoll(value: { at: string; error: string | null } | null) {
    this.factory.store.setKv("github:lastPoll", JSON.stringify(value));
  }

  /** The factories whose repositories are polled, each for its own label. */
  readonly factories: Factory[];
  /** The first factory: its store, telemetry and pump are shared by the others. */
  readonly factory: Factory;
  /** Polls every factory's PRs: polling needs no factory's definition. */
  private readonly prs: PullRequestGate;
  /** Reads the human feedback on the same PRs, with each factory's agent token. */
  private readonly feedback: PrFeedbackPoller;
  /** Reads Actions runs for workflow_run_completed triggers; tests replace it. */
  private readonly workflowRuns: WorkflowRunIO;
  /** Lists a repository's open PRs: one call answers for all of them (#178). */
  private readonly listPullRequests: ListPullRequests;
  private readonly now: () => number;
  private readonly readQuota: (
    env?: Record<string, string>,
  ) => Promise<GithubQuota>;
  private readonly githubApp: GithubApp | undefined;

  /**
   * GH_TOKEN for a recurring read of `repo` (#187): the GitHub App's
   * installation token when the App is installed on its owner, so the poll
   * spends the App's quota; undefined reads with gh's own login, as before.
   */
  private async appEnv(
    repo: string,
  ): Promise<Record<string, string> | undefined> {
    return this.appUsable ? this.appTokenEnv(repo) : undefined;
  }

  /** The App's token for `repo` as GH_TOKEN, whatever its quota. */
  private async appTokenEnv(
    repo: string,
  ): Promise<Record<string, string> | undefined> {
    const token = await this.githubApp?.tokenForRepo(repo);
    return token ? { GH_TOKEN: token } : undefined;
  }

  /** False while the App's quota is low: the poll reads with gh's own login. */
  private appUsable = true;

  /**
   * Read `repo` with the App's token where it covers it, and again with gh's
   * own login when the App's token is refused (a permission or a repository
   * the installation dropped since), so the App never stops a read.
   */
  private async withApp<T>(
    repo: string,
    read: (env: Record<string, string> | undefined) => Promise<T>,
  ): Promise<T> {
    const env = await this.appEnv(repo);
    if (!env) return read(undefined);
    try {
      return await read(env);
    } catch {
      return read(undefined);
    }
  }

  /** A repository the App is installed on, if any: whose quota the poll spends. */
  private async coveredRepository(): Promise<string | undefined> {
    if (!this.githubApp?.credentials()) return undefined;
    const repos = new Set([
      ...this.repositories(),
      ...this.factory.store
        .itemsWithOpenPr()
        .map((i) => repoOfPr(i.pr_url ?? ""))
        .filter((r): r is string => r !== undefined),
    ]);
    for (const repo of repos) if (await this.appTokenEnv(repo)) return repo;
    return undefined;
  }

  /** The repositories every factory's definition names. */
  private repositories(): string[] {
    return this.factories.flatMap(
      (f) =>
        f.definition?.factory.repositories.map((r) => `${r.owner}/${r.name}`) ??
        [],
    );
  }
  constructor(
    factories: Factory | readonly Factory[],
    workflowRuns: WorkflowRunIO = GH_WORKFLOW_RUNS,
    options: {
      now?: () => number;
      listPullRequests?: ListPullRequests;
      readQuota?: (env?: Record<string, string>) => Promise<GithubQuota>;
      /** Nakara's GitHub App (#187): its token reads what it is installed on. */
      githubApp?: GithubApp;
      /** Seconds between polls as the settings say now (#187: slower with webhooks on). */
      interval?: () => number;
    } = {},
  ) {
    this.interval = options.interval;
    this.readQuota = options.readQuota ?? readGithubQuota;
    this.githubApp = options.githubApp;
    this.workflowRuns = workflowRuns;
    this.listPullRequests = options.listPullRequests ?? ghListPullRequests;
    this.now = options.now ?? Date.now;
    this.factories = Array.isArray(factories) ? [...factories] : [factories];
    // biome-ignore lint/style/noNonNullAssertion: A registry has at least one factory.
    this.factory = this.factories[0]!;
    this.prs = new PullRequestGate(
      this.factory.store,
      undefined,
      this.factory.telemetry.log,
    );
    this.feedback = new PrFeedbackPoller(
      this.factory.store,
      undefined,
      this.factory.telemetry.log,
    );
  }

  /** Poll a factory registered while Nakara runs, from the next poll on. */
  add(factory: Factory): void {
    if (!this.factories.includes(factory)) this.factories.push(factory);
  }

  /** Stop polling a deleted factory; the first factory, whose store all share, is never deleted. */
  remove(factory: Factory): void {
    const index = this.factories.indexOf(factory);
    if (index > 0) this.factories.splice(index, 1);
  }

  private readonly interval: (() => number) | undefined;
  /** Seconds between polls, as last started. */
  intervalSeconds = 0;

  start(intervalSeconds: number): void {
    this.every(intervalSeconds);
    void this.poll();
  }

  /** Poll every `intervalSeconds` from now on, without polling now (#187). */
  every(intervalSeconds: number): void {
    clearInterval(this.timer);
    this.intervalSeconds = intervalSeconds;
    this.timer = setInterval(() => void this.poll(), intervalSeconds * 1000);
  }

  stop(): void {
    clearInterval(this.timer);
    clearTimeout(this.waking);
  }

  /** Poll at the pace the settings say now, if it changed (#187). */
  retime(): void {
    const next = this.interval?.();
    if (next && this.intervalSeconds && next !== this.intervalSeconds)
      this.every(next);
  }

  /** A wake waiting for its quiet period to end. */
  private waking: NodeJS.Timeout | undefined;

  /**
   * Poll soon because GitHub said something changed (#187): after `quietMs`
   * with no other wake, so a burst of deliveries makes one poll.
   */
  wake(quietMs = WAKE_QUIET_MS): void {
    clearTimeout(this.waking);
    this.waking = setTimeout(() => {
      this.waking = undefined;
      void this.poll();
    }, quietMs);
  }

  /** The poll that runs now: a second ask (the status bar's Retry) waits for it. */
  private running: Promise<void> | undefined;

  poll(): Promise<void> {
    this.running ??= this.pollOnce().finally(() => {
      this.running = undefined;
      // Webhooks turned on or off elsewhere: poll at the new pace from now on.
      this.retime();
    });
    return this.running;
  }

  private async pollOnce(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const errors: { factory: Factory; error: string }[] = [];
    try {
      // The App, when made: a key or installation GitHub refuses is said,
      // and the poll reads with gh's own login meanwhile.
      const app = this.githubApp;
      const problem = app?.problem();
      if (problem)
        errors.push({ factory: this.factory, error: `GitHub App: ${problem}` });
      else if (app?.credentials())
        await app
          .tokens()
          ?.installations()
          .catch((e: unknown) =>
            errors.push({
              factory: this.factory,
              error: `GitHub App: ${e instanceof Error ? e.message : String(e)}`,
            }),
          );
      // Both quotas are free to read (#178): gh's own login's, and the App's
      // when it covers a repository. A quota GitHub cannot report stops nothing.
      const covered = await this.coveredRepository();
      const own = await this.readQuota().catch(() => null);
      const appQuota = covered
        ? await this.readQuota(await this.appTokenEnv(covered)).catch(
            () => null,
          )
        : null;
      this.factory.store.setKv(
        QUOTA,
        JSON.stringify({ ...own, ...(appQuota && { app: appQuota }) }),
      );
      this.appUsable = !appQuota || quotaLow(appQuota) === null;
      const ownLow = own && quotaLow(own);
      // Low on gh's own login: the poll goes on only with an App to read with.
      if (ownLow && !(appQuota && this.appUsable)) {
        errors.push({ factory: this.factory, error: ownLow });
        return;
      }
      // No App and gh's own quota unknown, or only the App's low: read with gh's login.
      for (const factory of this.factories)
        await this.intake(factory, (error) => errors.push({ factory, error }));
      await this.checkPullRequests().catch((e: unknown) =>
        errors.push({
          factory: this.factory,
          error: `pull requests: ${String(e)}`,
        }),
      );
    } finally {
      this.busy = false;
      const at = new Date();
      const named = this.factories.length > 1;
      this.lastPoll = {
        at: at.toISOString(),
        error: errors.length
          ? errors
              .map(({ factory, error }) =>
                named && factory.record
                  ? `${factory.record.slug}: ${error}`
                  : error,
              )
              .join("\n")
              .slice(0, 2000)
          : null,
      };
      const { metrics } = this.factory.telemetry;
      metrics.lastPoll.set({ source: "github" }, at.getTime() / 1000);
      metrics.pollErrors.inc({ source: "github" }, errors.length);
      for (const { factory, error } of errors)
        factory.telemetry.log.warn("intake.poll_failed", {
          source: "github",
          error,
        });
    }
  }

  /**
   * Import the labeled issues of one factory's GitHub triggers: by default
   * its own repositories with its own label (factory:<alias>), into it.
   */
  private async intake(
    factory: Factory,
    fail: (error: string) => void,
  ): Promise<void> {
    const def = factory.definition;
    if (!def) return;
    const factoryRepos = def.factory.repositories.map(
      (r) => `${r.owner}/${r.name}`,
    );
    for (const automation of def.automations) {
      if (!automation.frontmatter.enabled) continue;
      for (const trigger of automation.frontmatter.triggers) {
        if (
          trigger.provider === "github" &&
          trigger.event === "workflow_run_completed"
        ) {
          for (const repo of filterList(trigger.filter?.repos) ?? factoryRepos)
            await this.intakeRuns(
              factory,
              repo,
              automation.name,
              trigger.filter,
            ).catch((e: unknown) =>
              fail(`${repo} [workflow runs]: ${String(e)}`),
            );
          continue;
        }
        if (trigger.provider !== "github" || trigger.event !== "issue_labeled")
          continue;
        const repos = filterList(trigger.filter?.repos) ?? factoryRepos;
        const labels = filterList(trigger.filter?.labels) ?? [def.label];
        // Bot labelers (GitHub Apps, templates) are refused unless named here.
        const bots = filterList(trigger.filter?.bots) ?? [];
        for (const repo of repos)
          for (const label of labels)
            await this.intakeLabeled(
              factory,
              repo,
              label,
              automation.name,
              bots,
            ).catch((e: unknown) => fail(`${repo} [${label}]: ${String(e)}`));
      }
    }
  }

  private async intakeLabeled(
    factory: Factory,
    repo: string,
    label: string,
    automation: string,
    bots: string[],
  ): Promise<void> {
    const out = await this.withApp(repo, (env) =>
      run(
        "gh",
        [
          "issue",
          "list",
          "--repo",
          repo,
          "--state",
          "open",
          "--label",
          label,
          "--json",
          "number,title,body,url,author",
          "--limit",
          "50",
        ],
        undefined,
        60_000,
        env,
      ),
    );
    const store = this.factory.store;
    for (const issue of JSON.parse(out || "[]") as Issue[]) {
      const ref = `github:${repo}#${issue.number}`;
      if (store.itemBySourceRef(ref)) continue;
      // Tracking issues the factory opens carry its label too; they are not new work.
      if (
        FACTORY_ISSUE.test(issue.body ?? "") ||
        store.itemByIssueUrl(issue.url)
      )
        continue;
      const labeling = await labeler(repo, issue.number, label);
      if (!labeling) {
        factory.telemetry.log.warn("intake.label_unreadable", {
          repo,
          issue: issue.number,
        });
        continue;
      }
      if (!(await this.mayLabel(factory, repo, issue.number, labeling, bots)))
        continue;
      let edits: BodyEdit[];
      try {
        edits = await this.editsWithoutWriteAccess(
          repo,
          issue.number,
          labeling.at,
        );
      } catch (error) {
        factory.telemetry.log.warn("intake.edits_unreadable", {
          repo,
          issue: issue.number,
          error: String(error),
        });
        continue;
      }
      const item = factory.createWorkItem({
        title: issue.title,
        request: issue.body || issue.title,
        requester: labeling.login,
        source: "github",
        sourceRef: ref,
        sourceUrl: issue.url,
        repo,
        automation,
        issueUrl: issue.url,
        requestEdited: edits.length > 0,
      });
      if (edits.length)
        this.factory.store.addMessage(item.id, "factory", editNote(edits));
    }
  }

  /**
   * Turn the repository's newly completed Actions runs that match the
   * trigger into work items: one open item per workflow, so a branch that
   * stays red does not queue an item per push.
   */
  private async intakeRuns(
    factory: Factory,
    repo: string,
    automation: string,
    filter: Record<string, unknown> | undefined,
  ): Promise<void> {
    const store = this.factory.store;
    // deleteFactory removes the cursors of a deleted factory.
    const key = `${runsKey(factory.record?.id ?? 0)}${automation}:${repo}`;
    const saved = store.getKv(key);
    const cursor = saved ? (JSON.parse(saved) as RunCursor) : null;
    const branches = filterList(filter?.branches) ?? [
      await this.workflowRuns.defaultBranch(repo),
    ];
    const runs = cursor
      ? await this.workflowRuns.runs(
          repo,
          branches.length === 1 ? (branches[0] ?? null) : null,
        )
      : [];
    const selected = selectRuns(
      runs,
      {
        repo,
        branches,
        conclusions: filterList(filter?.conclusions) ?? DEFAULT_CONCLUSIONS,
        workflows: filterList(filter?.workflows) ?? [],
        events: filterList(filter?.events) ?? DEFAULT_EVENTS,
      },
      cursor,
      new Date(),
    );
    const def = factory.definition?.automations.find(
      (a) => a.name === automation,
    );
    for (const run of selected.matches) {
      const ref = runRef(repo, run);
      // A conversation Automation (#151): one Conversation per red run.
      if (def?.frontmatter.action === "conversation") {
        const key = `conversation:${ref}`;
        if (store.getKv(key)) continue;
        const log = await this.workflowRuns.failedLog(repo, run.id);
        const work = workflowRunWork(repo, run, log);
        store.setKv(key, new Date().toISOString());
        factory.startConversation(
          work.title,
          automationFired(
            def.frontmatter.displayName ?? def.name,
            work.request,
            def.instructions,
          ),
        );
        continue;
      }
      const prefix = workflowPrefix(repo, run.workflow_id);
      const open = store
        .items({ open: true, factoryId: factory.record?.id })
        .some(
          (i) =>
            i.automation === automation && i.source_ref?.startsWith(prefix),
        );
      if (open || store.itemBySourceRef(ref)) continue;
      const log = await this.workflowRuns.failedLog(repo, run.id);
      factory.createWorkItem({
        ...workflowRunWork(repo, run, log),
        requester: null,
        source: "github",
        sourceRef: ref,
        sourceUrl: run.html_url,
        repo,
        automation,
      });
    }
    // Saved once the matches are items: a failed poll judges them again.
    store.setKv(key, JSON.stringify(selected.cursor));
  }

  /**
   * The edits made to the issue after the label was applied by someone without
   * write access. A collaborator fixing a typo is not flagged; an editor whose
   * access cannot be read is. Throws when the edits cannot be read: the issue
   * is imported at a later poll rather than unchecked.
   */
  private async editsWithoutWriteAccess(
    repo: string,
    issue: number,
    since: string,
  ): Promise<BodyEdit[]> {
    const edits = await editsAfter(repo, issue, since);
    const writers = new Map<string, boolean | null>();
    const flagged: BodyEdit[] = [];
    for (const edit of edits) {
      if (edit.login && !writers.has(edit.login))
        writers.set(edit.login, await hasWriteAccess(repo, edit.login));
      if (!(edit.login && writers.get(edit.login))) flagged.push(edit);
    }
    return flagged;
  }

  /**
   * Whether the labeler may start work: write access to the repository, or a
   * bot the trigger names. A refusal is remembered with the label event it
   * judged, so the issue is judged again only when the label is applied again.
   */
  private async mayLabel(
    factory: Factory,
    repo: string,
    issue: number,
    { login, at }: Labeling,
    bots: string[],
  ): Promise<boolean> {
    const store = this.factory.store;
    const key = `github:refused:${repo}#${issue}`;
    const seen = `${login}@${at}`;
    if (store.getKv(key) === seen) return false;
    const allowed = login.endsWith("[bot]")
      ? bots.includes(login)
      : await hasWriteAccess(repo, login);
    if (allowed === null) {
      // GitHub could not say: refuse for now, and ask again next poll.
      factory.telemetry.log.warn("intake.label_unreadable", {
        repo,
        issue,
        login,
      });
      return false;
    }
    if (!allowed) {
      store.setKv(key, seen);
      factory.telemetry.log.info("intake.label_refused", {
        repo,
        issue,
        login,
      });
    }
    return allowed;
  }

  /** The slug of an item's factory, for its agent token; undefined for the default token. */
  private slugOf(factoryId: number): string | undefined {
    return this.factories.find((f) => f.record?.id === factoryId)?.record?.slug;
  }

  private async checkPullRequests(): Promise<void> {
    const failed = await sweepPullRequests(
      this.factory.store,
      this.repositories(),
      {
        list: (repo) =>
          this.withApp(repo, (env) => this.listPullRequests(repo, env)),
        gate: (itemId, known) => this.prs.poll(itemId, known),
        feedback: (itemId, factoryId) =>
          this.feedback.poll(itemId, this.slugOf(factoryId)),
        now: this.now,
      },
    );
    void this.factory.pump();
    if (failed.length) throw new Error(failed.join("; "));
  }
}
