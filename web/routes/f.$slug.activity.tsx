import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type {
  ItemViewDto,
  LessonDto,
  OutcomeSide,
  OutcomesDto,
  ScorerDto,
  StageGroup,
  Tone,
} from "../../src/web/api.ts";
import { activityQuery, statusQuery } from "../lib/api";
import { EmptyState } from "../ui/empty-state";
import { Icon } from "../ui/icons";
import { TONE } from "../ui/tone";

const SOURCES = ["github", "telegram", "schedule", "manual"] as const;
type Source = (typeof SOURCES)[number];
const SOURCE_LABEL: Record<Source, string> = {
  github: "GitHub",
  telegram: "Telegram",
  schedule: "Schedule",
  manual: "Manual",
};
const GROUPS: { group: StageGroup; label: string; tone: Tone }[] = [
  { group: "triage", label: "Triage", tone: "muted" },
  { group: "planning", label: "Planning", tone: "muted" },
  { group: "building", label: "Building", tone: "building" },
  { group: "reviewing", label: "Reviewing", tone: "reviewing" },
  { group: "handoff", label: "Handoff", tone: "handoff" },
  { group: "complete", label: "Complete", tone: "muted" },
];
const NEEDS_YOU_TONE: Record<ItemViewDto["needsYou"]["kind"], Tone> = {
  spec: "attention",
  question: "attention",
  pr: "handoff",
  failed: "bad",
  none: "muted",
};

type Search = { source?: Source; hideComplete?: true };

export const Route = createFileRoute("/f/$slug/activity")({
  staticData: { title: "Activity" },
  // Unknown or malformed filters fall back to showing everything.
  validateSearch: (raw: Record<string, unknown>): Search => ({
    source: SOURCES.find((source) => source === raw.source),
    hideComplete: raw.hideComplete === true || undefined,
  }),
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(activityQuery(params.slug));
  },
  component: Activity,
});

function age(iso: string): string {
  const minutes = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${Math.floor(minutes)}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

function Activity() {
  const { slug } = Route.useParams();
  const { data, isError } = useQuery(activityQuery(slug));
  const { data: status } = useQuery(statusQuery);
  const repositories = status?.factories.find(
    (factory) => factory.slug === slug,
  )?.repositories;
  const { source, hideComplete } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [collapsed, setCollapsed] = useState<Set<StageGroup>>(
    () => new Set(["complete"]),
  );
  const toggle = (group: StageGroup) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  const all = data?.items ?? [];
  const items = all.filter(
    (item) =>
      (!source || item.source === source) &&
      !(hideComplete && item.group === "complete"),
  );

  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-page-title font-bold">Activity</h1>
        {data && (
          <p className="text-meta text-muted">
            {data.summary.open} open · {data.summary.needsYou} need you · $
            {data.summary.costUsd.toFixed(2)} total
          </p>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger className="filter-button">
              <Icon name="list-filter" className="h-3 w-3 text-muted" />
              Source: {source ? SOURCE_LABEL[source] : "all"}
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" className="menu">
                <DropdownMenu.RadioGroup
                  value={source ?? "all"}
                  onValueChange={(value) =>
                    navigate({
                      search: (prev) => ({
                        ...prev,
                        source: value === "all" ? undefined : (value as Source),
                      }),
                    })
                  }
                >
                  {(["all", ...SOURCES] as const).map((value) => (
                    <DropdownMenu.RadioItem
                      key={value}
                      value={value}
                      className="menu-item"
                    >
                      {value === "all" ? "All sources" : SOURCE_LABEL[value]}
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button
            type="button"
            className="filter-button"
            aria-pressed={Boolean(hideComplete)}
            onClick={() =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  hideComplete: hideComplete ? undefined : true,
                }),
              })
            }
          >
            <Icon name="eye-off" className="h-3 w-3 text-muted" />
            Hide complete
          </button>
        </div>
      </div>
      {data && data.outcomes.prs > 0 && <Outcomes outcomes={data.outcomes} />}
      {data && data.scores.length > 0 && <Scores scores={data.scores} />}
      {data && data.lessons.length > 0 && (
        <Lessons lessons={data.lessons} unchecked={data.uncheckedCorrections} />
      )}
      {repositories === 0 && (
        <EmptyState
          icon="folder-git-2"
          title="Add a repository to start"
          action={
            <Link
              to="/f/$slug/definition"
              params={{ slug }}
              className="primary flex items-center gap-1"
            >
              <Icon name="plus" className="h-icon w-icon" />
              Add repository
            </Link>
          }
        >
          Nakara needs at least one repository in factory.yaml before agents can
          work.
        </EmptyState>
      )}
      {!data ? (
        <p role="status" className="text-muted">
          {isError ? "Activity unavailable. Retrying…" : "Loading activity…"}
        </p>
      ) : all.length === 0 ? (
        // Without repositories, adding one is the only next step.
        repositories !== 0 && (
          <EmptyState
            icon="inbox"
            title="No work yet"
            action={
              <Link
                to="."
                search={(prev) => ({ ...prev, new: 1 })}
                className="primary flex items-center gap-1"
              >
                <Icon name="plus" className="h-icon w-icon" />
                New work
              </Link>
            }
          >
            Create work, label an issue factory:Nakara, or message the Telegram
            bot.
          </EmptyState>
        )
      ) : items.length === 0 ? (
        <p className="text-muted">No work items match these filters.</p>
      ) : (
        <div className="grid gap-1">
          {GROUPS.map(({ group, label, tone }) => {
            const rows = items.filter((item) => item.group === group);
            if (rows.length === 0) return null;
            const expanded = !collapsed.has(group);
            return (
              <section key={group} aria-label={label} className="grid gap-1">
                <h2>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={`group-${group}`}
                    onClick={() => toggle(group)}
                    className={`flex w-full items-center gap-2 rounded-control px-3 py-2 text-body font-semibold ${TONE[tone]}`}
                  >
                    <Icon
                      name="chevron-down"
                      className={`h-4 w-4 ${expanded ? "" : "-rotate-90"}`}
                    />
                    {label} <span className="font-normal">{rows.length}</span>
                  </button>
                </h2>
                <ul
                  id={`group-${group}`}
                  hidden={!expanded}
                  className="grid gap-1"
                >
                  {rows.map((item) => (
                    <Row key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}

const hours = (h: number) =>
  h < 1
    ? `${Math.round(h * 60)} min`
    : h < 48
      ? `${h.toFixed(1)} h`
      : `${(h / 24).toFixed(1)} d`;

/** What closed work came to; shown once a PR has closed. */
function Outcomes({ outcomes: o }: { outcomes: OutcomesDto }) {
  const stats: {
    label: string;
    value: string;
    note: string;
    title?: string;
  }[] = [
    {
      label: "Merge rate",
      value: `${Math.round((o.merged / o.prs) * 100)}%`,
      note: `${o.merged} of ${o.prs} PRs`,
    },
    {
      label: "Closed unmerged",
      value: String(o.closedUnmerged),
      note: "PRs closed without a merge",
    },
    {
      label: "Revisions per item",
      value: o.revisionsPerItem?.toFixed(1) ?? "—",
      note: "after review",
    },
    {
      label: "Cost per merged PR",
      value:
        o.costPerMergedPrUsd === null
          ? "—"
          : `$${o.costPerMergedPrUsd.toFixed(2)}`,
      note: "all closed work ÷ merged",
      title:
        "Runs on codex, qwen, or pi with openai-codex record $0, so this counts the other Claude and Pi runs only.",
    },
    {
      label: "Median cycle time",
      value: o.medianCycleHours === null ? "—" : hours(o.medianCycleHours),
      note: "request → merge",
    },
  ];
  return (
    <section aria-label="Outcomes" className="grid gap-2">
      <dl className="outcomes">
        {stats.map((s) => (
          <div key={s.label} title={s.title}>
            <dt className="text-meta text-muted">{s.label}</dt>
            <dd className="text-heading font-bold tabular-nums">{s.value}</dd>
            <dd className="text-caption text-muted">{s.note}</dd>
          </div>
        ))}
      </dl>
      {o.split && <OutcomeSplit split={o.split} />}
    </section>
  );
}

/** Best-of-N (#23): the same outcomes for items that ran one implement and those that ran attempts. */
function OutcomeSplit({ split }: { split: NonNullable<OutcomesDto["split"]> }) {
  const sides = [
    { label: "Single attempt", side: split.single },
    { label: "Best of N", side: split.bestOfN },
  ];
  const rows: { label: string; value: (s: OutcomeSide) => string }[] = [
    {
      label: "Merge rate",
      value: (s) => (s.prs ? `${Math.round((s.merged / s.prs) * 100)}%` : "—"),
    },
    {
      label: "Revisions per item",
      value: (s) => s.revisionsPerItem?.toFixed(1) ?? "—",
    },
    {
      label: "Cost per merged PR",
      value: (s) =>
        s.costPerMergedPrUsd === null
          ? "—"
          : `$${s.costPerMergedPrUsd.toFixed(2)}`,
    },
    {
      label: "Median cycle time",
      value: (s) =>
        s.medianCycleHours === null ? "—" : hours(s.medianCycleHours),
    },
  ];
  const fewest = Math.min(split.single.items, split.bestOfN.items);
  return (
    <div className="grid gap-1">
      <table className="outcome-split">
        <caption className="sr-only">Outcomes by attempts</caption>
        <thead>
          <tr>
            <th />
            {sides.map(({ label, side }) => (
              <th key={label} scope="col">
                {label}
                <span className="text-caption font-normal text-muted">
                  {" "}
                  · {side.items} closed item{side.items === 1 ? "" : "s"}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row" className="font-normal text-muted">
                {row.label}
              </th>
              {sides.map(({ label, side }) => (
                <td key={label} className="tabular-nums">
                  {row.value(side)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {fewest < 10 && (
        <p className="text-caption text-muted">
          Few closed items on one side ({fewest}): read no gain or loss into
          this yet.
        </p>
      )}
    </div>
  );
}

const rate = (r: number | null) =>
  r === null ? "—" : `${Math.round(r * 100)}%`;

/** Each scorer's judgments of sampled agent reports: does the work prove itself? */
function Scores({ scores }: { scores: ScorerDto[] }) {
  return (
    <section aria-label="Scores" className="grid gap-2">
      {scores.map((s) => (
        <dl
          key={s.scorer}
          className="outcomes"
          aria-label={`Scorer ${s.scorer}`}
        >
          <div>
            <dt className="text-meta text-muted">Scorer</dt>
            <dd className="text-heading font-bold">{s.scorer}</dd>
            <dd className="text-caption text-muted">
              {s.sampled} sampled
              {s.sampled - s.scored - s.failed > 0
                ? `, ${s.sampled - s.scored - s.failed} judging`
                : ""}
            </dd>
          </div>
          <div>
            <dt className="text-meta text-muted">Pass rate</dt>
            <dd className="text-heading font-bold tabular-nums">
              {s.passRate === null ? "—" : `${Math.round(s.passRate * 100)}%`}
            </dd>
            <dd className="text-caption text-muted">
              {s.passed} of {s.scored} judged
            </dd>
            {s.split && (
              <dd
                className="text-caption text-muted"
                title="Items that ran one implement, and those that ran Best-of-N attempts; only a picked attempt is judged."
              >
                single {rate(s.split.single.passRate)} · best of N{" "}
                {rate(s.split.bestOfN.passRate)}
              </dd>
            )}
          </div>
          <div>
            <dt className="text-meta text-muted">Mean score</dt>
            <dd className="text-heading font-bold tabular-nums">
              {s.meanScore === null ? "—" : s.meanScore.toFixed(2)}
            </dd>
            <dd className="text-caption text-muted">0 to 1</dd>
          </div>
          <div title="The score run failed, was stopped, or its report named no label of the scorer.">
            <dt className="text-meta text-muted">Not judged</dt>
            <dd
              className={`text-heading font-bold tabular-nums ${s.failed ? "text-attn" : ""}`}
            >
              {s.failed}
            </dd>
            <dd className="text-caption text-muted">
              score runs without a label
            </dd>
          </div>
        </dl>
      ))}
    </section>
  );
}

/** Approved lessons and their recurrences: T4 is done at 3 lessons whose mistakes stay at 0. */
function Lessons({
  lessons,
  unchecked,
}: {
  lessons: LessonDto[];
  unchecked: number;
}) {
  const recurrences = lessons.reduce((sum, l) => sum + l.recurrences, 0);
  return (
    <section aria-label="Lessons" className="grid gap-2">
      <dl className="outcomes">
        <div>
          <dt className="text-meta text-muted">Approved lessons</dt>
          <dd className="text-heading font-bold tabular-nums">
            {lessons.length}
          </dd>
          <dd className="text-caption text-muted">in the learnings skill</dd>
        </div>
        <div>
          <dt className="text-meta text-muted">Recurrences</dt>
          <dd
            className={`text-heading font-bold tabular-nums ${recurrences ? "text-bad" : ""}`}
          >
            {recurrences}
          </dd>
          <dd className="text-caption text-muted">mistakes that came back</dd>
        </div>
        <div title="A proposal still waited, the budget was spent, the reflect run failed, or the factory had no reflect agent. Check these corrections yourself before trusting 0 recurrences.">
          <dt className="text-meta text-muted">Not checked</dt>
          <dd
            className={`text-heading font-bold tabular-nums ${unchecked ? "text-attn" : ""}`}
          >
            {unchecked}
          </dd>
          <dd className="text-caption text-muted">
            corrections no reflect run saw
          </dd>
        </div>
      </dl>
      <ul className="grid gap-1 text-meta">
        {lessons.map((l) => (
          <li key={l.id} className="flex items-baseline gap-2">
            <span
              className={`shrink-0 tabular-nums ${l.recurrences ? "text-bad" : "text-muted"}`}
              title="Recurrences"
            >
              ×{l.recurrences}
            </span>
            <span className="min-w-0">
              {l.lines.join(" ")}{" "}
              <span className="text-muted">({l.mistake})</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Row({ item }: { item: ItemViewDto }) {
  const { agent, needsYou } = item;
  return (
    <li className="flex items-center gap-3 rounded-control px-3 py-2 hover:bg-soft">
      <span
        className={`flex h-tile w-tile shrink-0 items-center justify-center rounded-control ${TONE[agent.tone]}`}
        title={`${agent.name}${agent.running ? " (running)" : ""}`}
      >
        <Icon name={agent.icon} className="h-4 w-4" />
        <span className="sr-only">{agent.name}</span>
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 grow basis-title">
          <span className="mr-3 text-meta text-muted">#{item.id}</span>
          <Link
            className="font-medium hover:underline"
            to="/items/$itemId"
            params={{ itemId: String(item.id) }}
          >
            {item.title}
          </Link>
        </p>
        <span className="flex flex-wrap items-center gap-2">
          {needsYou.label && (
            <span
              className={`chip font-medium ${TONE[NEEDS_YOU_TONE[needsYou.kind]]}`}
            >
              <Icon name="circle-alert" className="h-3 w-3" />
              {needsYou.label}
            </span>
          )}
          {item.chips.map((chip) =>
            chip.url ? (
              <a
                key={chip.kind}
                className="chip border border-line hover:underline"
                href={chip.url}
              >
                <Icon name={chip.icon} className="h-3 w-3" />
                {chip.label}
              </a>
            ) : (
              <span key={chip.kind} className="chip border border-line">
                <Icon name={chip.icon} className="h-3 w-3" />
                {chip.label}
              </span>
            ),
          )}
        </span>
        <span className="ml-auto flex gap-3">
          <span className="w-cost text-right text-meta text-muted tabular-nums">
            ${item.budget.usedUsd.toFixed(2)}
          </span>
          <time
            className="w-age text-right text-meta text-muted"
            dateTime={item.updatedAt}
            title={item.updatedAt}
          >
            {age(item.updatedAt)}
          </time>
        </span>
      </div>
    </li>
  );
}
