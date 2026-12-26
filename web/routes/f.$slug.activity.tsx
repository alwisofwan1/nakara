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
import { Segmented } from "../ui/segmented";
import {
  LESSONS_SHOWN,
  lessonView,
  sortLessons,
} from "../features/activity/lessons";
import { TONE } from "../ui/tone";

const SOURCES = ["github", "telegram", "schedule", "manual"] as const;
type Source = (typeof SOURCES)[number];
const SOURCE_LABEL: Record<Source, string> = {
  github: "GitHub",
  telegram: "Telegram",
  schedule: "Schedule",
  manual: "Manual",
};
const SOURCE_OPTIONS = [
  { value: "all", label: "All" },
  ...SOURCES.map((value) => ({ value, label: SOURCE_LABEL[value] })),
] as const;
const GROUPS: { group: StageGroup; label: string }[] = [
  { group: "triage", label: "Triage" },
  { group: "planning", label: "Planning" },
  { group: "building", label: "Building" },
  { group: "reviewing", label: "Reviewing" },
  { group: "handoff", label: "Handoff" },
  { group: "complete", label: "Complete" },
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

  const setSource = (value: Source | "all") =>
    navigate({
      search: (prev) => ({
        ...prev,
        source: value === "all" ? undefined : value,
      }),
    });

  return (
    <section className="activity">
      <div className="activity-head">
        <div className="activity-title">
          <h1 className="text-page-title">Activity</h1>
          {data && (
            <p className="text-meta text-muted tabular-nums">
              {data.summary.open} open ·{" "}
              {data.summary.needsYou
                ? `${data.summary.needsYou} need you`
                : "nothing needs you"}{" "}
              · ${data.summary.costUsd.toFixed(2)} spent
            </p>
          )}
        </div>
        <Segmented
          label="Source"
          options={SOURCE_OPTIONS}
          value={source ?? "all"}
          onChange={setSource}
        />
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
          <Icon name="eye-off" className="size-icon-sm text-muted" />
          Hide complete
        </button>
      </div>
      {data && data.outcomes.prs > 0 && <Outcomes outcomes={data.outcomes} />}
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
        <div className="grid gap-3">
          <h2 className="text-title">Work Items</h2>
          {GROUPS.map(({ group, label }) => {
            const rows = items.filter((item) => item.group === group);
            if (rows.length === 0) return null;
            const expanded = !collapsed.has(group);
            return (
              <section key={group} aria-label={label} className="grid gap-1">
                <h3>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={`group-${group}`}
                    onClick={() => toggle(group)}
                    className="stage-toggle"
                  >
                    <Icon name="chevron-down" className="stage-chevron" />
                    {label} <span className="tabular-nums">{rows.length}</span>
                  </button>
                </h3>
                <ul id={`group-${group}`} hidden={!expanded} className="grid">
                  {rows.map((item) => (
                    <Row key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {data && (data.scores.length > 0 || data.lessons.length > 0) && (
        <div className="activity-pair">
          {data.scores.length > 0 && <Scores scores={data.scores} />}
          {data.lessons.length > 0 && (
            <Learning
              lessons={data.lessons}
              unchecked={data.uncheckedCorrections}
            />
          )}
        </div>
      )}
      {data && data.lessons.length > 0 && (
        <Lessons slug={slug} lessons={data.lessons} />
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
      <dl className="outcome-strip">
        {stats.map((s) => (
          <div key={s.label} title={s.title}>
            <dt className="stat-label">{s.label}</dt>
            <dd className="stat-value">{s.value}</dd>
            <dd className="stat-note">{s.note}</dd>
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

/** One figure in a card: label, value and what it counts. */
function Stat({
  label,
  value,
  note,
  title,
}: {
  label: string;
  value: string;
  note?: string;
  title?: string;
}) {
  return (
    <div title={title}>
      <dt className="stat-label">{label}</dt>
      <dd className="stat-value">{value}</dd>
      {note && <dd className="stat-note">{note}</dd>}
    </div>
  );
}

/** Each scorer's judgments of sampled agent reports: does the work prove itself? */
function Scores({ scores }: { scores: ScorerDto[] }) {
  return (
    <section aria-label="Scores" className="grid gap-4">
      {scores.map((s) => (
        <div key={s.scorer} className="activity-card">
          <h2 className="flex flex-wrap items-baseline gap-2 text-title">
            Quality
            <span className="font-mono text-caption font-normal text-muted">
              {s.scorer}
            </span>
          </h2>
          <dl className="card-stats" aria-label={`Scorer ${s.scorer}`}>
            <Stat
              label="Pass rate"
              value={
                s.passRate === null ? "—" : `${Math.round(s.passRate * 100)}%`
              }
              note={`${s.passed} of ${s.scored} judged`}
            />
            <Stat
              label="Mean score"
              value={s.meanScore === null ? "—" : s.meanScore.toFixed(2)}
              note="0 to 1"
            />
            <Stat
              label="Not judged"
              value={String(s.failed)}
              note="score runs without a label"
              title="The score run failed, was stopped, or its report named no label of the scorer."
            />
          </dl>
          <p className="stat-note">
            {s.sampled} sampled
            {s.sampled - s.scored - s.failed > 0
              ? `, ${s.sampled - s.scored - s.failed} judging`
              : ""}
            {s.split && (
              <span title="Items that ran one implement, and those that ran Best-of-N attempts; only a picked attempt is judged.">
                {" "}
                · single {rate(s.split.single.passRate)} · best of N{" "}
                {rate(s.split.bestOfN.passRate)}
              </span>
            )}
          </p>
        </div>
      ))}
    </section>
  );
}

/** Approved lessons and their recurrences: T4 is done at 3 lessons whose mistakes stay at 0. */
function Learning({
  lessons,
  unchecked,
}: {
  lessons: LessonDto[];
  unchecked: number;
}) {
  const recurrences = lessons.reduce((sum, l) => sum + l.recurrences, 0);
  return (
    <section aria-label="Learning" className="activity-card">
      <h2 className="text-title">Learning</h2>
      <dl className="card-stats">
        <Stat
          label="Approved lessons"
          value={String(lessons.length)}
          note="in the agents' prompt"
        />
        <Stat
          label="Recurrences"
          value={String(recurrences)}
          note="mistakes that came back"
        />
        <Stat
          label="Not checked"
          value={String(unchecked)}
          note="corrections no reflect run saw"
          title="A proposal still waited, the budget was spent, the reflect run failed, or the factory had no reflect agent. Check these corrections yourself before trusting 0 recurrences."
        />
      </dl>
    </section>
  );
}

function Lessons({ slug, lessons }: { slug: string; lessons: LessonDto[] }) {
  const [all, setAll] = useState(false);
  const sorted = sortLessons(lessons);
  const shown = all ? sorted : sorted.slice(0, LESSONS_SHOWN);
  return (
    <section aria-label="Lessons" className="grid gap-2">
      <h2 className="flex flex-wrap items-baseline gap-2 text-title">
        Lessons
        <span className="text-meta font-normal text-muted">
          most repeated first
        </span>
        <Link
          to="/f/$slug/lessons"
          params={{ slug }}
          className="link-button ml-auto"
        >
          Edit lessons
        </Link>
      </h2>
      <ul className="lesson-list">
        {shown.map((l) => {
          const { rule, how, why } = lessonView(l);
          return (
            <li key={l.id} className="lesson">
              <span
                className="lesson-count"
                data-zero={l.recurrences === 0 || undefined}
                title={`Came back ${l.recurrences} ${l.recurrences === 1 ? "time" : "times"}`}
              >
                ×{l.recurrences}
              </span>
              <div className="lesson-body">
                <p className="font-semibold">{rule}</p>
                {how && <p className="text-meta text-muted">{how}</p>}
                {why && (
                  <details className="lesson-why">
                    <summary>Why this lesson exists</summary>
                    <p>{why}</p>
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {sorted.length > LESSONS_SHOWN && (
        <button
          type="button"
          className="link-button"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? "Show fewer lessons" : `Show all ${sorted.length} lessons`}
        </button>
      )}
    </section>
  );
}

function Row({ item }: { item: ItemViewDto }) {
  const { agent, needsYou } = item;
  return (
    <li
      className="activity-row"
      data-complete={item.group === "complete" || undefined}
    >
      <span
        className={`size-avatar-sm flex shrink-0 items-center justify-center rounded-row ${TONE[agent.tone]}`}
        title={`${agent.name}${agent.running ? " (running)" : ""}`}
      >
        <Icon name={agent.icon} className="size-icon-sm" />
        <span className="sr-only">{agent.name}</span>
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 grow basis-title">
          <span className="mr-3 font-mono text-caption text-muted">
            #{item.id}
          </span>
          <Link
            className="activity-row-title"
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
              <Icon name="circle-alert" className="size-icon-sm" />
              {needsYou.label}
            </span>
          )}
          {item.chips.map((chip) =>
            chip.url ? (
              <a
                key={chip.kind}
                className="chip bg-soft text-muted hover:text-text"
                href={chip.url}
              >
                <Icon name={chip.icon} className="size-icon-sm" />
                {chip.label}
              </a>
            ) : (
              <span key={chip.kind} className="chip bg-soft text-muted">
                <Icon name={chip.icon} className="size-icon-sm" />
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
