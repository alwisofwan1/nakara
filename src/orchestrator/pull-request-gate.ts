// A Work Item's Pull Request gate (CONTEXT.md: Handoff Gate, Push-only
// Follow-up). Its state lives in kv under keys only this module knows:
// `ci-wait:<item>` (the PR whose pending checks a handoff waits on),
// `ci-failed:<item>`, `push-only:<item>` ("available:<PR branch>" from a
// handoff refused for unpushed work until a push-only follow_up uses it, then
// "used" until the next handoff gets the work there) and
// `pr-closed:<item>:<url>` (a closed PR is reported once).
import { attemptsState } from "../db/attempts.ts";
import { policyState, type Store, type WorkItem } from "../db.ts";
import {
  type Definition,
  hasSpecAgent,
  hasVerifyAgent,
} from "../definition/load.ts";
import {
  checksReadError,
  checksRefusal,
  checksStatus,
  type PrCheck,
  readFailedLogs,
  readPrChecks,
} from "../domain/checks.ts";
import { gateEvidence, type PolicyState } from "../domain/policy.ts";
import {
  findUnpushed,
  GH_PR,
  type PrIO,
  PUSH_ONLY_OFFER,
  prHeadReadError,
  type Unpushed,
  unpushedPaused,
  unpushedRefusal,
  unpushedStatus,
  wrongBaseRefusal,
  wrongBaseStatus,
} from "../domain/pushed.ts";
import { run } from "../runner/workspace.ts";
import { type Logger, silentLogger } from "../telemetry/log.ts";
import { parsePrUrl, samePr } from "../domain/pr-url.ts";
import {
  branchRules,
  itemRules,
  requiredBase,
  workChange,
} from "../domain/repository-plan.ts";
import { prFeedbackOpen } from "./pr-feedback.ts";
import { clearVerify, latestVerify, verifyPolicy } from "./verify.ts";

const WAIT = "ci-wait:";
const FAILED = "ci-failed:";
const PUSH_ONLY = "push-only:";
const CLOSED = "pr-closed:";
const PUSH_ONLY_AVAILABLE = "available:";
const PUSH_ONLY_USED = "used";

/** GitHub as the gate reads it; tests replace it. */
export interface PullRequestPort extends PrIO {
  readPrChecks(prUrl: string): Promise<PrCheck[]>;
  /** The end of the failed GitHub Actions jobs' logs; null when none could be read. Absent: no logs. */
  readFailedLogs?(checks: PrCheck[]): Promise<string | null>;
  /** The state `gh pr view` reports: OPEN, MERGED or CLOSED. */
  readPrState(prUrl: string): Promise<string>;
}

export const GH_PULL_REQUESTS: PullRequestPort = {
  ...GH_PR,
  readPrChecks: (prUrl) => readPrChecks(prUrl),
  readFailedLogs: (checks) => readFailedLogs(checks),
  async readPrState(prUrl) {
    const out = await run(
      "gh",
      ["pr", "view", prUrl, "--json", "state"],
      undefined,
      60_000,
    );
    return (JSON.parse(out) as { state: string }).state;
  },
};

/** The kv key prefixes of an item's gate state, for deleting a factory's items. */
export const ITEM_KEY_PREFIXES = [WAIT, FAILED, PUSH_ONLY, CLOSED] as const;

/**
 * An item's policy state with the gate's part: failed CI, the push-only
 * follow_up, unanswered PR feedback, and the evidence for the checks its
 * factory added to the Handoff Gate. Every handoff, the Foreman's tool and the
 * applier alike, is judged on it.
 */
export function policyFor(store: Store, item: WorkItem): PolicyState {
  const pushOnly = store.getKv(PUSH_ONLY + item.id) ?? "";
  return {
    ...policyState(item),
    ...gateEvidence(store.runs(item.id)),
    ciFailed: Boolean(store.getKv(FAILED + item.id)),
    ...verifyPolicy(store, item.id),
    pushOnlyBranch: pushOnly.startsWith(PUSH_ONLY_AVAILABLE)
      ? pushOnly.slice(PUSH_ONLY_AVAILABLE.length)
      : null,
    prFeedback: prFeedbackOpen(store, item.id),
    waitsFor: linkState(store, item),
    branchRules: branchRules(item, humanMessages(store, item.id)),
    attemptsState: attemptsState(store.repos.attempts.of(item.id)),
  };
}

const humanMessages = (store: Store, itemId: number): string[] =>
  store
    .messages(itemId)
    .filter((m) => m.author === "human")
    .map((m) => m.body);

/** The part of an item's policy state that only the loaded definition can tell. */
export const definitionPolicy = (
  store: Store,
  item: WorkItem,
  def: Definition,
): Pick<
  PolicyState,
  "specAgent" | "verifyAgent" | "workChange" | "ruleState"
> => ({
  ruleState: {
    repositories: def.factory.repositories.map((r) => ({
      slug: `${r.owner}/${r.name}`,
      baseBranch: r.baseBranch,
      branchName: r.branchName,
      setup: r.setup,
      meta: r.meta || undefined,
    })),
    known: store.repos.rules.known(item.factory_id),
  },
  specAgent: hasSpecAgent(def),
  verifyAgent: hasVerifyAgent(def),
  workChange: workChange(item, def, {
    messages: humanMessages(store, item.id),
    taken: store.repos.items.workBranches(item),
    busy: store
      .runs(item.id)
      .some(
        (r) =>
          ["SPEC", "IMPLEMENT", "CUSTOM"].includes(r.agent_type) &&
          (r.status === "queued" || r.status === "running"),
      ),
  }),
});

/** What a Linked Work Item waits for (#148), as Policy reads it. */
function linkState(store: Store, item: WorkItem): PolicyState["waitsFor"] {
  if (item.waits_for === null) return null;
  const other = store.repos.items.links(item.id).waitsFor;
  if (!other) return null;
  return {
    label: `${other.factory} #${other.id}`,
    merged: other.merged,
    closed: other.stage === "complete" || other.stage === "cancelled",
  };
}

/** Where a handoff looks for work that never reached the PR; a gate without them (the poller's) never hands off. */
export interface Workspaces {
  definition: () => Definition;
  workDir: string;
}

export class PullRequestGate {
  private readonly store: Store;
  private readonly io: PullRequestPort;
  private readonly log: Logger;
  private readonly workspaces: Workspaces | undefined;

  constructor(
    store: Store,
    io: PullRequestPort = GH_PULL_REQUESTS,
    log: Logger = silentLogger,
    workspaces?: Workspaces,
  ) {
    this.store = store;
    this.io = io;
    this.log = log;
    this.workspaces = workspaces;
  }

  policyFor(item: WorkItem): PolicyState {
    return policyFor(this.store, item);
  }

  /**
   * Record the item's PR. A different PR starts fresh: not merged, and no CI
   * wait, CI failure or verify carried over from the previous PR.
   * Re-recording the same PR changes nothing, so its merge is reported once.
   * True when the PR is new to the item.
   */
  record(itemId: number, prUrl: string): boolean {
    // The same PR in another spelling (a trailing slash, other casing) is not a new PR.
    if (samePr(this.store.item(itemId)?.pr_url, prUrl)) return false;
    this.store.transaction(() => {
      this.store.updateItem(itemId, { pr_url: prUrl, pr_merged: 0 });
      this.store.setKv(WAIT + itemId, "");
      this.store.setKv(FAILED + itemId, "");
      this.store.setKv(PUSH_ONLY + itemId, "");
      clearVerify(this.store, itemId);
    });
    return true;
  }

  /**
   * Keep the item's verify tied to its PR head: a failed or unrun verify of
   * an older head (someone pushed since) or of another PR no longer holds
   * review and handoff back. The head is read like handoff reads it; when
   * it cannot be read, the result stands, so a failure is never lifted on a
   * guess.
   */
  async refreshVerify(itemId: number): Promise<void> {
    const result = latestVerify(this.store, itemId);
    if (!result || result.status === "passed") return;
    const prUrl = this.store.item(itemId)?.pr_url;
    if (!prUrl || !samePr(prUrl, result.prUrl)) {
      clearVerify(this.store, itemId);
      return;
    }
    let head: string;
    try {
      head = (await this.io.readPrHead(prUrl)).sha;
    } catch (error) {
      this.log.warn("verify.head_read_failed", {
        item_id: itemId,
        pr_url: prUrl,
        error,
      });
      return;
    }
    // A verify recorded while GitHub was read is not the one checked here.
    if (
      head === result.head ||
      latestVerify(this.store, itemId)?.head !== result.head
    )
      return;
    clearVerify(this.store, itemId);
    this.log.info("verify.stale", {
      item_id: itemId,
      verified: result.head,
      head,
    });
  }

  /** Whether the item waits for its PR's pending checks, so it is not stalled. */
  waitingOnCi(item: WorkItem): boolean {
    return this.store.getKv(WAIT + item.id) === item.pr_url;
  }

  /** Use up the push-only follow_up the policy allowed: its PR branch, or null when none is available. */
  takePushOnly(item: WorkItem): string | null {
    const branch = this.policyFor(item).pushOnlyBranch ?? null;
    if (branch) this.store.setKv(PUSH_ONLY + item.id, PUSH_ONLY_USED);
    return branch;
  }

  /**
   * A handoff of the recorded PR: the work must be on it and its checks must
   * pass. A refusal is written here (messages, a checks_updated event, or
   * waiting_human) and returns ok false; ok true carries the head the checks
   * ran on.
   */
  async handoff(
    itemId: number,
    prUrl: string,
  ): Promise<{ ok: true; headSha: string } | { ok: false }> {
    const log = this.log.child({ item_id: itemId });
    const refused = { ok: false } as const;
    let headSha: string;
    let base: string | undefined;
    let unpushed: Unpushed | null;
    try {
      // Read before the checks: they are the checks of this commit.
      const head = await this.io.readPrHead(prUrl);
      headSha = head.sha;
      base = head.base;
      unpushed = this.workspaces
        ? await findUnpushed(
            this.io,
            this.workspaces.definition(),
            this.workspaces.workDir,
            itemId,
            prUrl,
            head,
            this.store.repos.attempts.picked(itemId)?.attempt ?? null,
            itemRules(this.store.item(itemId) ?? { repository_plan: null }),
          )
        : null;
    } catch (error) {
      log.warn("pr_head.read_failed", { pr_url: prUrl, error });
      this.store.setKv(WAIT + itemId, "");
      this.store.updateItem(itemId, { status: "waiting_human" });
      this.store.addMessage(itemId, "factory", prHeadReadError(prUrl, error));
      return refused;
    }
    const pr = parsePrUrl(prUrl);
    const item = this.store.item(itemId);
    const required =
      pr && item ? requiredBase(item, `${pr.owner}/${pr.name}`) : null;
    if (required !== null && base !== required) {
      log.info("action.refused", { action: "handoff", reason: "wrong_base" });
      this.store.setKv(WAIT + itemId, "");
      this.store.addMessage(
        itemId,
        "factory",
        wrongBaseStatus(prUrl, base, required),
      );
      this.store.addEvent(itemId, "checks_updated", {
        prUrl,
        message: wrongBaseRefusal(prUrl, base, required),
      });
      return refused;
    }
    const pushOnly = PUSH_ONLY + itemId;
    if (unpushed && this.store.getKv(pushOnly) === PUSH_ONLY_USED) {
      // The push-only follow_up did not get the work there: a human decides.
      log.info("action.refused", {
        action: "handoff",
        reason: "unpushed_after_push_only",
      });
      this.store.setKv(WAIT + itemId, "");
      this.store.updateItem(itemId, { status: "waiting_human" });
      this.store.addMessage(itemId, "factory", unpushedPaused(unpushed, prUrl));
      return refused;
    }
    if (unpushed) {
      log.info("action.refused", { action: "handoff", reason: "unpushed" });
      this.store.setKv(WAIT + itemId, "");
      this.store.setKv(pushOnly, PUSH_ONLY_AVAILABLE + unpushed.head.branch);
      this.store.addMessage(itemId, "factory", unpushedStatus(unpushed, prUrl));
      this.store.addEvent(itemId, "checks_updated", {
        prUrl,
        message: `${unpushedRefusal(unpushed, prUrl)} ${PUSH_ONLY_OFFER}`,
      });
      return refused;
    }
    // The work reached the PR: a later refusal offers a push-only follow_up again.
    this.store.setKv(pushOnly, "");
    let reason: string | null;
    let status: string | null;
    let pending: boolean;
    let checks: PrCheck[];
    try {
      checks = await this.io.readPrChecks(prUrl);
      reason = checksRefusal(checks);
      status = checksStatus(checks, prUrl);
      const failed = checks.some(
        (c) => c.bucket === "fail" || c.bucket === "cancel",
      );
      pending = checks.some((c) => c.bucket === "pending") && !failed;
      this.store.setKv(FAILED + itemId, failed ? "1" : "");
    } catch (error) {
      log.warn("pr_checks.read_failed", { pr_url: prUrl, error });
      this.store.setKv(WAIT + itemId, "");
      this.store.updateItem(itemId, { status: "waiting_human" });
      this.store.addMessage(itemId, "factory", checksReadError(error));
      return refused;
    }
    this.store.setKv(WAIT + itemId, pending ? prUrl : "");
    if (reason) {
      // The refusal instructs the foreman (via checks_updated, now or when
      // pending checks finish); the operator only sees the CI status.
      if (status) this.store.addMessage(itemId, "factory", status);
      if (!pending) {
        const log = await this.failedLogs(checks, itemId, prUrl);
        this.store.addEvent(itemId, "checks_updated", {
          prUrl,
          message: reason,
          ...(log ? { log } : {}),
        });
      }
      return refused;
    }
    return { ok: true, headSha };
  }

  /** The failed jobs' log ends for the foreman; null when none, never a throw. */
  private async failedLogs(
    checks: PrCheck[],
    itemId: number,
    prUrl: string,
  ): Promise<string | null> {
    if (!this.io.readFailedLogs) return null;
    try {
      return await this.io.readFailedLogs(checks);
    } catch (error) {
      this.log.warn("pr_checks.log_read_failed", {
        item_id: itemId,
        pr_url: prUrl,
        error,
      });
      return null;
    }
  }

  /**
   * Poll the item's PR: finished pending checks, a merge or a close become
   * events. The foreman can record another PR while GitHub is read, so each
   * write first re-checks that the item still tracks the PR that was polled;
   * nothing awaits between that check and the write. Resolves to the state
   * GitHub reported, undefined when the PR was not read.
   */
  async poll(
    itemId: number,
    /**
     * What the repository's open-PR list already said (#178): the state is
     * not read again, and checks it shows pending are not read yet.
     */
    known?: { url: string; state: string; checks: string },
  ): Promise<string | undefined> {
    const store = this.store;
    const url = store.item(itemId)?.pr_url;
    if (!url) return;
    const tracked = () => {
      const now = store.item(itemId);
      return now?.pr_url === url && now.pr_merged === 0;
    };
    const waitKey = WAIT + itemId;
    if (!tracked()) return;
    if (store.getKv(waitKey) && store.getKv(waitKey) !== url)
      store.setKv(waitKey, "");
    if (!/\/pull\/\d+/.test(url)) return;
    // Said of another PR when the item recorded a new one meanwhile: unused.
    const told = known?.url === url ? known : undefined;
    const state = told?.state ?? (await this.io.readPrState(url));
    if (!tracked()) return state;
    if (
      state === "OPEN" &&
      store.getKv(waitKey) === url &&
      told?.checks !== "pending"
    ) {
      try {
        const checks = await this.io.readPrChecks(url);
        if (!checks.some((c) => c.bucket === "pending")) {
          const log = checksRefusal(checks)
            ? await this.failedLogs(checks, itemId, url)
            : null;
          store.transaction(() => {
            if (!tracked() || store.getKv(waitKey) !== url) return;
            store.setKv(waitKey, "");
            const message = checksRefusal(checks);
            store.setKv(FAILED + itemId, message ? "1" : "");
            store.addEvent(itemId, "checks_updated", {
              prUrl: url,
              message: message ?? "Checks passed. Retry handoff.",
              ...(message && log ? { log } : {}),
            });
          });
        }
      } catch (error) {
        this.log.warn("pr_checks.read_failed", {
          item_id: itemId,
          pr_url: url,
          error,
        });
        if (!tracked() || store.getKv(waitKey) !== url) return;
        store.setKv(waitKey, "");
        store.updateItem(itemId, { status: "waiting_human" });
        store.addMessage(itemId, "factory", checksReadError(error));
      }
    }
    if (state === "MERGED" || state === "CLOSED") store.setKv(waitKey, "");
    if (state === "MERGED") {
      store.transaction(() => {
        if (!tracked()) return;
        store.updateItem(itemId, { pr_merged: 1 });
        store.addEvent(itemId, "pr_merged", { prUrl: url });
      });
    } else if (state === "CLOSED") {
      const key = `${CLOSED}${itemId}:${url}`;
      if (store.getKv(key)) return state;
      store.setKv(key, "1");
      store.addEvent(itemId, "pr_closed", { prUrl: url });
    }
    return state;
  }
}
