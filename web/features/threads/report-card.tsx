import { Link } from "@tanstack/react-router";
import type { ReportDto } from "../../../src/web/api.ts";
import { timeOfDay } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { money } from "../item/item-cards";

/** The report card a `nakara` message carries (#146), if it carries one. */
export const reportOf = (meta: unknown): ReportDto | undefined => {
  const report = (meta as { report?: ReportDto } | null)?.report;
  return report && typeof report.stats === "object" ? report : undefined;
};

const perMerge = (usd: number | null) => (usd === null ? "—" : money(usd));
/** The Needs you rows a card lists; the rest are in the Inbox. */
const NEEDS_SHOWN = 5;

/**
 * A report read from the factories' data, as it was when posted: today's
 * numbers, every factory's line at Home, and what needs the Operator.
 */
export function ReportCard({ report }: { report: ReportDto }) {
  const { stats } = report;
  const name =
    report.factory === null
      ? "Report of every factory"
      : `Report of #${report.factory}`;
  return (
    <section className="report-card" aria-label={name}>
      <header className="report-head">
        <Icon name="chart" className="size-icon text-muted" />
        <h4 className="report-title">{name}</h4>
        <time className="report-time" dateTime={report.at} title={report.at}>
          {timeOfDay(report.at)}
        </time>
      </header>
      <ul className="report-stats" aria-label="Today">
        <Stat label="Merged today" value={String(stats.mergedToday)} />
        <Stat
          label="Waiting on you"
          value={String(stats.waiting)}
          tone={stats.waiting ? "attention" : undefined}
        />
        <Stat label="Live runs" value={String(stats.liveRuns)} />
        <Stat
          label="Spent today"
          value={money(stats.spentTodayUsd)}
          of={stats.capUsd === null ? undefined : `of ${money(stats.capUsd)}`}
        />
      </ul>
      {report.scope === "all" && report.factories.length > 0 && (
        <table className="report-factories">
          <caption className="sr-only">Factories</caption>
          <thead>
            <tr>
              <th scope="col">Factory</th>
              <th scope="col">Today</th>
              <th scope="col" className="report-cost">
                Per merged PR
                <span className="block font-normal">this week / last</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {report.factories.map((f) => (
              <tr key={f.slug}>
                <th scope="row">
                  <Link to="/f/$slug/threads" params={{ slug: f.slug }}>
                    #{f.slug}
                  </Link>
                </th>
                <td className="text-muted">{f.summary}</td>
                <td className="report-cost">
                  {perMerge(f.costPerMergedPr.thisWeekUsd)}
                  <span className="text-faint">
                    {" / "}
                    {perMerge(f.costPerMergedPr.lastWeekUsd)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="grid gap-1">
        <h5 className="report-subhead">Needs you</h5>
        {report.needsYou.length ? (
          <ul className="report-needs" aria-label="Needs you">
            {report.needsYou.slice(0, NEEDS_SHOWN).map((n) => (
              <li key={n.itemId} className="report-need">
                <span className="min-w-0 truncate">
                  <span className="text-muted tabular-nums">#{n.itemId}</span>{" "}
                  {n.title}
                </span>
                <span className="report-need-label">{n.label}</span>
                <Link
                  to="/items/$itemId"
                  params={{ itemId: String(n.itemId) }}
                  className="report-open"
                  aria-label={`Open #${n.itemId} ${n.title}`}
                >
                  Open
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-caption text-muted">Nothing needs you.</p>
        )}
        {report.needsYou.length > NEEDS_SHOWN && (
          <Link
            to="/inbox"
            search={report.factory ? { factory: report.factory } : {}}
            className="report-more"
          >
            {report.needsYou.length - NEEDS_SHOWN} more in the Inbox
          </Link>
        )}
      </div>
      <footer className="report-foot">no model run · $0</footer>
    </section>
  );
}

function Stat({
  label,
  value,
  of,
  tone,
}: {
  label: string;
  value: string;
  of?: string;
  tone?: "attention";
}) {
  return (
    <li className="report-stat">
      <span
        className={`report-stat-value ${tone === "attention" ? "text-attn" : ""}`}
      >
        {value}
        {of && <span className="report-stat-of"> {of}</span>}
      </span>
      <span className="report-stat-label">{label}</span>
    </li>
  );
}
