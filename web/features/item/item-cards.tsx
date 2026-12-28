import { RefText } from "../../ui/markdown";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import type {
  ActionCardDto,
  ItemDetailDto,
  Tone,
} from "../../../src/web/api.ts";
import {
  cancelItem,
  mergeItemPr,
  raiseBudget,
  reverifyItem,
  raiseRunLimit,
  retryItem,
  runQuery,
  sendItemMessage,
} from "../../lib/api";
import { splitUrls } from "../../lib/markdown-text";
import { formatDuration, relativeTime, runDuration } from "../../lib/format";
import { Icon, type IconName } from "../../ui/icons";
import { Segmented } from "../../ui/segmented";
import { NewWorkDialog } from "../new-work/newWork";
import { StopRunButton } from "../run/stop-run";
import { TONE } from "../../ui/tone";

// The action card at the bottom of a work item's conversation, one per state,
// and the pieces the work item page shares with it.

export type Item = ItemDetailDto;
export type Card<K extends ActionCardDto["kind"]> = Extract<
  ActionCardDto,
  { kind: K }
>;
type RunStatus = Item["runs"][number]["status"];

export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "muted" },
  running: { label: "Running", tone: "building" },
  succeeded: { label: "Succeeded", tone: "handoff" },
  failed: { label: "Failed", tone: "bad" },
  cancelled: { label: "Cancelled", tone: "muted" },
  interrupted: { label: "Interrupted", tone: "muted" },
};

const REVIEW_OUTCOME: Record<
  NonNullable<Card<"complete">["reviewOutcome"]>,
  string
> = {
  accepted: "passed",
  revision_needed: "revision needed",
  human_decision: "human decision needed",
};

/** Re-render on an interval for relative times and live durations. */
export function useNow(intervalMs: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export const money = (usd: number) => `$${usd.toFixed(2)}`;

/** Plain text with its URLs turned into links. */
export function Linkified({ text }: { text: string }) {
  const parts = splitUrls(text);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <a
            // biome-ignore lint/suspicious/noArrayIndexKey: Static text segments.
            key={index}
            href={part}
            className="text-accent hover:underline"
          >
            {part}
          </a>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: Static text segments.
          <RefText key={index} text={part} />
        ),
      )}
    </>
  );
}

export function Tile({ icon, tone }: { icon: IconName; tone: Tone }) {
  return (
    <span
      className={`flex h-row-tile w-row-tile shrink-0 items-center justify-center rounded-control ${TONE[tone]}`}
    >
      <Icon name={icon} className="h-3 w-3" />
    </span>
  );
}

function CardShell({
  icon,
  tone,
  title,
  subtitle,
  children,
  label,
}: {
  icon: IconName;
  tone: Tone;
  title: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  label: string;
}) {
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-3 rounded-control border border-line bg-bg p-4"
    >
      <div className="flex items-center gap-3">
        <Tile icon={icon} tone={tone} />
        <div className="min-w-0">
          <h2 className="font-semibold">{title}</h2>
          {subtitle && <p className="text-caption text-muted">{subtitle}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

export function Actions({ children }: { children: ReactNode }) {
  return <div className="card-actions">{children}</div>;
}

/** The limit a failed item stopped at, when that is why it waits. */
export function pausedAt(item: Item): "budget" | "run-limit" | null {
  if (item.card.kind !== "failed") return null;
  if (item.budget.exhausted) return "budget";
  if (item.runLimit.exhausted) return "run-limit";
  return null;
}

/** The action card at the bottom of the conversation, for what is not an ask. */
export function ActionCard({ item, now }: { item: Item; now: number }) {
  const card = item.card;
  switch (card.kind) {
    // What waits on the Operator is an ask card in the conversation.
    case "question":
    case "spec":
    case "pr":
      return null;
    case "live":
      return <LiveCard card={card} />;
    case "failed":
      return pausedAt(item) ? null : <FailedCard item={item} card={card} />;
    case "complete":
      return (
        <CardShell
          label="Action"
          icon="circle-check"
          tone="muted"
          title={card.merged ? "Merged and completed" : "Completed"}
          subtitle={[
            card.prLabel && `${card.prLabel}${card.merged ? " merged" : ""}`,
            `${formatDuration(card.durationMs)} total`,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <dl className="flex flex-wrap gap-8">
            <Stat label="Cost" value={money(card.costUsd)} />
            <Stat label="Runs" value={String(card.runs)} />
            <Stat label="Revisions" value={String(card.revisions)} />
            <Stat
              label="Review"
              value={[
                card.reviews === 0
                  ? "none"
                  : `${card.reviews} round${card.reviews === 1 ? "" : "s"}`,
                card.reviewOutcome &&
                  `${REVIEW_OUTCOME[card.reviewOutcome]}${card.revised ? " → revised" : ""}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          </dl>
        </CardShell>
      );
    case "cancelled":
      return (
        <CardShell
          label="Action"
          icon="ban"
          tone="muted"
          title="Cancelled"
          subtitle={`${relativeTime(card.at, now)} · running runs were stopped`}
        >
          <p className="text-meta">
            Cancelling is final for this item. Duplicate it as new work to try
            again with the same request.
          </p>
          <Actions>
            <DuplicateButton item={item} />
          </Actions>
        </CardShell>
      );
    case "none":
      return null;
  }
}

/** Opens the New work modal with the item's title, request, repo and automation. */
function DuplicateButton({ item }: { item: Item }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="primary flex items-center gap-1"
        onClick={() => setOpen(true)}
      >
        <Icon name="copy" className="h-3 w-3" />
        Duplicate as new work
      </button>
      <NewWorkDialog
        slug={item.factory}
        open={open}
        onOpenChange={setOpen}
        prefill={{
          title: item.title,
          request: item.request,
          repo: item.details.repo,
          automation: item.details.automation,
        }}
      />
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-caption text-muted">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}

export function FormError({ error }: { error: Error | null }) {
  return error ? (
    <p role="alert" className="form-error">
      {error.message}
    </p>
  ) : null;
}

/** Invalidate the item after an action; SSE then keeps it current. */
export function useItemMutation<T>(fn: (value: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void client.invalidateQueries({ queryKey: ["items"] }),
  });
}

function LiveCard({ card }: { card: Card<"live"> }) {
  const { run } = card;
  const now = useNow(1000);
  // Only the dialog's wording depends on the runner; the run page query has it.
  const docker = useQuery(runQuery(run.id)).data?.docker ?? false;
  const elapsed = runDuration(
    { status: run.status, startedAt: run.startedAt, durationMs: null },
    now,
  );
  return (
    <CardShell
      label="Action"
      icon={run.icon}
      tone={run.tone}
      title={run.title}
      subtitle={
        run.status === "queued"
          ? "Queued for a free slot"
          : `Running ${elapsed === null ? "" : formatDuration(elapsed)}`
      }
    >
      <Actions>
        <Link
          to="/runs/$runId"
          params={{ runId: String(run.id) }}
          className="ghost flex items-center gap-1"
        >
          <Icon name="square-arrow-out-up-right" className="h-3 w-3" />
          Open run
        </Link>
        <StopRunButton run={{ id: run.id, status: run.status, docker }} />
      </Actions>
    </CardShell>
  );
}

export const CHECKS_LABEL = {
  passing: "checks passing",
  failing: "checks failing",
  pending: "checks pending",
  none: "no checks",
} as const;

/** The checks the factory added to an item's Handoff Gate, each met or not met. */
export function GateChecks({ checks }: { checks: Item["handoffGate"] }) {
  return (
    <ul className="flex flex-col gap-1" aria-label="Handoff Gate checks">
      {checks.map((c) => (
        <li key={c.check} className="flex items-center gap-2 text-meta">
          <Icon
            name={c.met ? "circle-check" : "square"}
            className={`h-3 w-3 ${c.met ? "text-ok" : "text-muted"}`}
          />
          <span>{c.label}</span>
          <span className={c.met ? "text-ok" : "text-muted"}>
            {c.met ? "met" : "not met"}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function MergeButton({
  itemId,
  prLabel,
  headSha,
  admin,
  onDone,
}: {
  itemId: number;
  prLabel: string;
  headSha: string;
  /** Merge without the approval GitHub asks for. */
  admin: boolean;
  onDone?: () => void;
}) {
  const label = `Merge ${prLabel}${admin ? " with admin rights" : ""}`;
  const [open, setOpen] = useState(false);
  // The commit shown when the dialog opened: a refetch behind it must not
  // change what the Operator confirms.
  const [seen, setSeen] = useState(headSha);
  const mutation = useItemMutation(() => mergeItemPr(itemId, seen, admin));
  // Until the poller reports the merge, the card stays; do not offer it twice.
  if (mutation.isSuccess)
    return (
      <button
        type="button"
        className="primary flex items-center gap-1"
        disabled
      >
        <Icon name="git-merge" className="h-3 w-3" />
        Merged
      </button>
    );
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSeen(headSha);
        if (next && mutation.isError) mutation.reset();
      }}
    >
      <Dialog.Trigger className="primary flex items-center gap-1">
        <Icon name="git-merge" className="h-3 w-3" />
        {label}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal">
          <div className="modal-head">
            <Dialog.Title className="font-semibold">{label}?</Dialog.Title>
          </div>
          <div className="modal-body">
            <Dialog.Description>
              This confirms commit{" "}
              <span className="font-mono">{seen.slice(0, 7)}</span>. If the pull
              request changes first, nothing merges and you decide again. Nakara
              merges with the first method the repository allows (squash, merge
              commit, rebase).{" "}
              {admin
                ? "GitHub asks for an approval, and this merge skips it and the branch's other rules. CI must still pass."
                : "Branch protection still applies."}{" "}
              The branch is kept.
            </Dialog.Description>
            <FormError error={mutation.error} />
          </div>
          <div className="modal-foot">
            <Dialog.Close className="ghost">Not yet</Dialog.Close>
            <button
              type="button"
              className="primary"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate(undefined, {
                  onSuccess: () => {
                    setOpen(false);
                    onDone?.();
                  },
                })
              }
            >
              {mutation.isPending ? "Merging…" : label}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function RequestChanges({
  itemId,
  prLabel,
}: {
  itemId: number;
  prLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const mutation = useItemMutation((text: string) =>
    sendItemMessage(itemId, `Changes requested on ${prLabel}:\n\n${text}`),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!feedback.trim()) return;
    mutation.mutate(feedback.trim(), {
      onSuccess: () => {
        setFeedback("");
        setOpen(false);
      },
    });
  };
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="ghost flex items-center gap-1">
        <Icon name="message-square" className="h-3 w-3" />
        Request changes
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <form onSubmit={submit}>
            <div className="modal-head">
              <Dialog.Title className="font-semibold">
                Request changes on {prLabel}
              </Dialog.Title>
              <Dialog.Close className="icon-button" aria-label="Close">
                <Icon name="x" className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <div className="modal-body">
              <label className="field">
                <span className="field-label">
                  Feedback
                  <span className="field-hint">sent to the foreman</span>
                </span>
                <textarea
                  rows={5}
                  className="input"
                  value={feedback}
                  onChange={(event) => setFeedback(event.target.value)}
                  placeholder="Rename the flag and add a test for…"
                />
              </label>
              <FormError error={mutation.error} />
            </div>
            <div className="modal-foot">
              <Dialog.Close className="ghost">Cancel</Dialog.Close>
              <button
                type="submit"
                className="primary"
                disabled={!feedback.trim() || mutation.isPending}
              >
                Send feedback
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Nakara's verify of the PR head, when it failed or could not run (#91):
 * the Operator re-runs it with the live definition instead of spending a
 * revision, e.g. after fixing the verify list or a flaky test.
 */
export function VerifyCard({ item }: { item: Item }) {
  const verify = item.verify;
  const rerun = useItemMutation(() => reverifyItem(item.id));
  if (!verify || item.closed || verify.status === "passed") return null;
  const running = verify.rerunning || rerun.isPending;
  return (
    <CardShell
      label="Verify"
      icon="circle-alert"
      tone="bad"
      title={
        verify.status === "failed"
          ? `${verify.ci ? "CI" : "Verify"} failed: ${verify.failed ?? "a command"}`
          : "Verify could not run"
      }
      subtitle={`${verify.repo} at ${verify.head}`}
    >
      <p className="text-meta">
        {verify.status === "error" && verify.reason ? `${verify.reason} ` : ""}
        Review and handoff wait until verify passes.{" "}
        <Link
          to="/runs/$runId"
          params={{ runId: String(verify.runId) }}
          className="text-accent"
        >
          {verify.ci ? "It followed" : "The output is on"} run #{verify.runId}.
        </Link>{" "}
        {verify.ci
          ? "If the cause is outside the change (a flaky test), re-run the failed job on GitHub, then re-run verify: it reads CI again and spends no revision."
          : "If the cause is outside the change (the verify list, a flaky test), fix it and re-run verify: it runs the current definition's commands on the PR head and spends no revision."}
      </p>
      <FormError error={rerun.error} />
      <Actions>
        <button
          type="button"
          className="primary flex items-center gap-1"
          disabled={running}
          onClick={() => rerun.mutate(undefined)}
        >
          <Icon name="rotate-ccw" className="h-3 w-3" />
          {running ? "Re-running verify…" : "Re-run verify"}
        </button>
      </Actions>
    </CardShell>
  );
}

function FailedCard({ item, card }: { item: Item; card: Card<"failed"> }) {
  const { budget, runLimit } = item;
  const retry = useItemMutation(() => retryItem(item.id));
  const raiseRuns = useItemMutation(() => raiseRunLimit(item.id));
  const busy = retry.isPending || raiseRuns.isPending;
  const held = budget.exhausted
    ? "Raise the budget first"
    : runLimit.exhausted
      ? "Raise the run limit first"
      : undefined;
  return (
    <CardShell
      label="Action"
      icon="circle-alert"
      tone="bad"
      title={card.reason}
      subtitle={[
        `${money(budget.usedUsd)} of ${money(budget.limitUsd)}`,
        `${runLimit.used} of ${runLimit.max} runs`,
        card.lastRun && `last run ${card.lastRun.agent} failed`,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      <BudgetBar {...budget} />
      {card.detail && (
        <p className="text-meta whitespace-pre-wrap">
          <Linkified text={card.detail} />
        </p>
      )}
      <FormError error={retry.error ?? raiseRuns.error} />
      <Actions>
        {card.lastRun && (
          <button
            type="button"
            className="primary flex items-center gap-1"
            disabled={busy || Boolean(held)}
            title={held}
            onClick={() => {
              raiseRuns.reset();
              retry.mutate(undefined);
            }}
          >
            <Icon name="rotate-ccw" className="h-3 w-3" />
            Retry
          </button>
        )}
        <RaiseBudgetButton item={item} />
        {runLimit.exhausted && (
          <button
            type="button"
            className="ghost flex items-center gap-1"
            disabled={busy}
            onClick={() => {
              retry.reset();
              raiseRuns.mutate(undefined);
            }}
          >
            <Icon name="plus" className="h-3 w-3" />
            Raise run limit +10
          </button>
        )}
        <CancelButton item={item} label="Cancel item" />
      </Actions>
    </CardShell>
  );
}

/** Every review of its open pull request is used: the Operator may add one. */
export const reviewsUsedUp = (item: Item) =>
  item.counters.reviews.used >= item.counters.reviews.max &&
  !item.closed &&
  item.details.pr !== null &&
  !item.details.pr.merged;

const AMOUNTS = ["10", "25", "50"] as const;
type Amount = (typeof AMOUNTS)[number] | "other";
/** The API's bounds on one raise. */
const RAISE_MIN = 1;
const RAISE_MAX = 1000;

/** Raise the budget by a chosen amount, and add a review with it when none is left. */
export function RaiseBudgetButton({
  item,
  className = "ghost",
  onRaised,
}: {
  item: Item;
  className?: string;
  onRaised?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={`${className} flex items-center gap-1`}>
        <Icon name="plus" className="h-3 w-3" />
        Raise budget
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal">
          <RaiseBudgetForm
            item={item}
            onDone={() => setOpen(false)}
            onRaised={onRaised}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RaiseBudgetForm({
  item,
  onDone,
  onRaised,
}: {
  item: Item;
  onDone: () => void;
  onRaised?: (() => void) | undefined;
}) {
  const { usedUsd, limitUsd } = item.budget;
  const [amount, setAmount] = useState<Amount>("25");
  const [other, setOther] = useState("");
  const noReviews = reviewsUsedUp(item);
  const [addReview, setAddReview] = useState(true);
  const raise = useItemMutation(() =>
    raiseBudget(item.id, {
      amountUsd: usd,
      addReview: noReviews && addReview,
    }),
  );
  const usd = Number(amount === "other" ? other : amount);
  const valid = usd >= RAISE_MIN && usd <= RAISE_MAX;
  const next = limitUsd + usd;
  // The item would stay stopped: its spend is past the raised budget too.
  const short = valid && next <= usedUsd;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid)
          raise.mutate(undefined, {
            onSuccess: () => {
              onDone();
              onRaised?.();
            },
          });
      }}
    >
      <div className="modal-head">
        <Dialog.Title className="font-semibold">
          Raise the budget of #{item.id}
        </Dialog.Title>
      </div>
      <div className="modal-body">
        <Dialog.Description className="text-meta text-muted">
          {money(usedUsd)} of {money(limitUsd)} spent.
        </Dialog.Description>
        <Segmented<Amount>
          label="Amount to add"
          className="justify-self-start"
          value={amount}
          onChange={setAmount}
          options={[
            ...AMOUNTS.map((value) => ({ value, label: `+$${value}` })),
            { value: "other", label: "Other" },
          ]}
        />
        {amount === "other" && (
          <label className="field">
            <span className="field-label">
              Amount in USD
              <span className="field-hint">
                {RAISE_MIN} to {RAISE_MAX}
              </span>
            </span>
            <input
              className="input"
              type="number"
              inputMode="decimal"
              min={RAISE_MIN}
              max={RAISE_MAX}
              step="any"
              required
              value={other}
              onChange={(event) => setOther(event.target.value)}
            />
          </label>
        )}
        {noReviews && (
          <label className="flex items-center gap-2 text-meta">
            <input
              type="checkbox"
              checked={addReview}
              onChange={(event) => setAddReview(event.target.checked)}
            />
            Add a review too: {item.counters.reviews.used} of{" "}
            {item.counters.reviews.max} are used
          </label>
        )}
        {valid && (
          <p className="text-meta" role="status">
            New budget: <strong>{money(next)}</strong>
            {short && ". It has spent more than that, so it stays stopped."}
          </p>
        )}
        {item.runs.some((run) => run.status === "running") && (
          <p className="text-meta text-muted">
            The current run keeps its old limit. The next run uses the new
            budget.
          </p>
        )}
        <FormError error={raise.error} />
      </div>
      <div className="modal-foot">
        <Dialog.Close type="button" className="ghost">
          Close
        </Dialog.Close>
        <button
          type="submit"
          className="primary"
          disabled={!valid || raise.isPending}
        >
          {valid ? `Raise by ${money(usd)}` : "Raise"}
        </button>
      </div>
    </form>
  );
}

export function CancelButton({
  item,
  label = "Cancel",
}: {
  item: Item;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <CancelDialog item={item} open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        className={`ghost flex items-center gap-1 ${label === "Cancel" ? "" : "text-bad"}`}
      >
        <Icon
          name={label === "Cancel" ? "circle-stop" : "x"}
          className="h-3 w-3"
        />
        {label}
      </Dialog.Trigger>
    </CancelDialog>
  );
}

/** The confirmation of Cancel, with its trigger, if any, as `children`. */
export function CancelDialog({
  item,
  open,
  onOpenChange,
  children,
}: {
  item: Item;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
}) {
  const mutation = useItemMutation(() => cancelItem(item.id));
  const pr = item.details.pr ?? item.details.specPr;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {children}
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal">
          <div className="modal-head">
            <Dialog.Title className="font-semibold">
              Cancel #{item.id}?
            </Dialog.Title>
          </div>
          <div className="modal-body">
            <Dialog.Description>
              Running agents are stopped and queued runs are dropped. Cancelling
              is final: the item cannot resume.
            </Dialog.Description>
            <dl className="flex flex-col gap-1 text-meta">
              <div>
                <dt className="inline font-semibold">Kept: </dt>
                <dd className="inline">
                  the branch and {pr ? pr.label : "any draft PR"} stay on{" "}
                  GitHub. Nothing is closed or deleted there.
                </dd>
              </div>
              <div>
                <dt className="inline font-semibold">Removed: </dt>
                <dd className="inline">
                  the item's local worktree. Uncommitted changes in it are lost.
                </dd>
              </div>
            </dl>
            <FormError error={mutation.error} />
          </div>
          <div className="modal-foot">
            <Dialog.Close className="ghost">Keep working</Dialog.Close>
            <button
              type="button"
              className="primary bg-bad"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate(undefined, {
                  onSuccess: () => onOpenChange(false),
                })
              }
            >
              Cancel work item
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function BudgetBar({
  ratio,
  exhausted,
  low = false,
}: {
  ratio: number;
  exhausted: boolean;
  low?: boolean;
}) {
  return (
    <div
      // The amounts are written next to the bar.
      aria-hidden="true"
      data-ratio={ratio}
      className="h-1 overflow-hidden rounded-control bg-line"
    >
      <div
        className={`h-full ${exhausted ? "bg-bad" : low ? "bg-attn-dot" : "bg-accent"}`}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}
