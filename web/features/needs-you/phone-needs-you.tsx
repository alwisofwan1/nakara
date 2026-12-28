import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
  InboxDto,
  InboxEntryDto,
  InboxKind,
} from "../../../src/web/api.ts";
import { useDecisions } from "../../app/decisions";
import { FactoryFilter } from "../../app/factory";
import { useToast } from "../../app/toast";
import { itemQuery, raiseRunLimit } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { age, KIND } from "../inbox/inbox-list";
import { LessonList, NoticeLists, noticeCount } from "../inbox/notice-lists";
import { RaiseBudgetButton } from "../item/item-cards";
import { plainLine } from "../threads/threads";
import { approveSpec, retryRun, sendAnswer } from "./decide";
import {
  entryIcon,
  entryKey,
  entryLabel,
  inOrder,
  KINDS,
  wayOf,
} from "./needs-you";

/**
 * A phone's Needs you (docs/specs/phone-redesign-3.md, 20 to 23): every
 * decision, the ones that hold an agent first, then setup and lessons.
 */
export function PhoneNeedsYou({
  data,
  failed,
  kind,
  factory,
  onFilter,
}: {
  data: InboxDto | undefined;
  failed: boolean;
  kind: InboxKind | undefined;
  factory: string | undefined;
  onFilter: (next: {
    kind?: InboxKind | undefined;
    factory?: string | undefined;
  }) => void;
}) {
  const { pending } = useDecisions();
  const all = (data?.entries ?? []).filter(
    (entry) => !pending.has(entryKey(entry)),
  );
  const { blocked, ready } = inOrder(
    kind ? all.filter((entry) => entry.kind === kind) : all,
  );
  const setup = data && !kind ? noticeCount(data) + data.lessons.length : 0;
  return (
    <section className="phone-tab-page pb-4">
      <header className="phone-large">
        <h1 className="phone-large-title">Needs you</h1>
        {all.length > 0 && (
          <Link
            to="/catch-up"
            search={{ factory }}
            className="phone-wait-action mr-2"
          >
            Catch up
          </Link>
        )}
      </header>
      {!data ? (
        <p role="status" className="phone-list-empty">
          {failed ? "Needs you is unavailable. Retrying…" : "Loading…"}
        </p>
      ) : (
        <>
          <fieldset className="phone-chips">
            <legend className="sr-only">Filter by kind</legend>
            {([undefined, ...KINDS] as const).map((value) => {
              const count = value
                ? all.filter((entry) => entry.kind === value).length
                : all.length;
              // One with nothing stays only while it is what is shown.
              if (value && count === 0 && value !== kind) return null;
              return (
                <button
                  key={value ?? "all"}
                  type="button"
                  className="phone-filter-chip gap-1.5 tabular-nums"
                  aria-pressed={kind === value}
                  data-selected={kind === value || undefined}
                  onClick={() => onFilter({ kind: value })}
                >
                  {value ? KIND[value].pill : "All"} {count}
                </button>
              );
            })}
          </fieldset>
          <div className="need-factory">
            <FactoryFilter
              value={factory}
              onChange={(value) => onFilter({ factory: value })}
            />
          </div>
          <Decisions label="An agent waits on these" entries={blocked} />
          <Decisions label="Ready when you are" entries={ready} />
          {blocked.length + ready.length === 0 && (
            <p className="phone-list-empty">
              {kind || factory
                ? "Nothing here waits for you."
                : "Nothing waits for you. Specs, questions and ready Pull Requests show up here and on Telegram."}
            </p>
          )}
          {setup > 0 && (
            <>
              <h2 className="phone-list-heading">Setup and lessons</h2>
              <NoticeLists data={data} />
              {data.lessons.length > 0 && <LessonList lessons={data.lessons} />}
            </>
          )}
        </>
      )}
    </section>
  );
}

function Decisions({
  label,
  entries,
}: {
  label: string;
  entries: InboxEntryDto[];
}) {
  if (entries.length === 0) return null;
  return (
    <>
      <h2 className="phone-list-heading">{label}</h2>
      <ul aria-label={label}>
        {entries.map((entry) => (
          <Row key={entryKey(entry)} entry={entry} />
        ))}
      </ul>
    </>
  );
}

const thread = (entry: InboxEntryDto) =>
  ({
    to: "/f/$slug/threads",
    params: { slug: entry.factory },
    search: { item: entry.itemId },
  }) as const;

function Row({ entry }: { entry: InboxEntryDto }) {
  return (
    <li className="need">
      <Icon name={entryIcon(entry)} className="need-icon" />
      <div className="min-w-0 flex-1">
        <Link {...thread(entry)} className="need-main">
          <span className="need-where">
            #{entry.factory} · {entryLabel(entry)}{" "}
            <time dateTime={entry.at}>{age(entry.at)}</time>
          </span>
          <span className="need-title">{entry.title}</span>
          <span className="need-say">
            {plainLine(entry.summary.split("\n", 1)[0] ?? "")}
          </span>
        </Link>
        <div className="need-actions">
          <Actions entry={entry} />
        </div>
      </div>
    </li>
  );
}

function Actions({ entry }: { entry: InboxEntryDto }) {
  const { decide } = useDecisions();
  const { approval } = entry;
  switch (wayOf(entry)) {
    case "answer":
      return (
        <>
          {approval?.options.map((option) => (
            <button
              key={option}
              type="button"
              className="need-action"
              onClick={() => decide(sendAnswer(approval.id, option, entry))}
            >
              {option}
            </button>
          ))}
          <Link {...thread(entry)} className="need-action">
            Write an answer
          </Link>
        </>
      );
    case "approve":
      return (
        approval && (
          <button
            type="button"
            className="need-action"
            onClick={() => decide(approveSpec(approval.id, entry))}
          >
            Approve Spec
          </button>
        )
      );
    case "merge":
      return (
        <Link {...thread(entry)} className="need-action">
          Review and merge
        </Link>
      );
    case "budget":
      return <RaiseBudget id={entry.itemId} />;
    case "runs":
      return <RaiseRuns id={entry.itemId} />;
    case "retry":
      return (
        <button
          type="button"
          className="need-action"
          onClick={() => decide(retryRun(entry.itemId, entry))}
        >
          Retry
        </button>
      );
    case "thread":
      return (
        <Link {...thread(entry)} className="need-action">
          Open the thread
        </Link>
      );
  }
}

/** The dialog tells the item's own numbers, so it waits for them. */
function RaiseBudget({ id }: { id: number }) {
  const { data } = useQuery(itemQuery(id));
  return data ? (
    <RaiseBudgetButton item={data} className="need-action" />
  ) : (
    <button type="button" className="need-action" disabled>
      Raise budget
    </button>
  );
}

/** Ten more runs, at once: it only lets the item go on. */
export function RaiseRuns({
  id,
  className = "need-action",
  onDone,
}: {
  id: number;
  className?: string;
  onDone?: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const raise = useMutation({
    mutationFn: () => raiseRunLimit(id),
    onSuccess: () => {
      for (const queryKey of [["items"], ["inbox"], ["status"]])
        void client.invalidateQueries({ queryKey });
      toast({ title: "Run limit raised by 10", tone: "ok" });
      onDone?.();
    },
    onError: (error) => toast({ title: error.message, tone: "bad" }),
  });
  return (
    <button
      type="button"
      className={className}
      disabled={raise.isPending || raise.isSuccess}
      onClick={() => raise.mutate()}
    >
      Raise run limit +10
    </button>
  );
}
