// Bot commands (#181): questions about state answered from the read models,
// with no Run and nothing spent (ADR 0007 rule 8). The web composer, Slack
// and Telegram all answer them here, as Markdown each channel formats.
import { openPrsModel } from "../intake/pull-request-sweep.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { inboxEntry, readInbox } from "./inbox.ts";
import { itemView, linkOf, stateLabel } from "./items.ts";
import { readReport } from "./report.ts";

export type CommandName = "inbox" | "prs" | "status" | "report";
export interface Command {
  name: CommandName;
  /** What follows the command, trimmed: "#12" for /status #12. */
  arg: string;
}

const COMMAND = /^\/(inbox|prs|status|report)(?:\s+([\s\S]*))?$/i;

/** The command a message is, or null: only a message that starts with one. */
export function parseCommand(text: string): Command | null {
  const m = COMMAND.exec(text.trim());
  if (!m) return null;
  return {
    name: (m[1] ?? "").toLowerCase() as CommandName,
    arg: (m[2] ?? "").trim(),
  };
}

export interface CommandScope {
  /** A factory's channel answers for that factory; omitted, for every factory. */
  factoryId?: number | null;
  /**
   * Where a Work Item link points: "" for the web's own pages, a public URL
   * for a chat; omitted, the chat's public URL if one is set, else no link.
   */
  links?: string;
  now?: Date;
}

type Registry = Pick<FactoryRegistry, "store" | "factories" | "config">;

const prLabel = (url: string) => {
  const n = /\/pull\/(\d+)/.exec(url)?.[1];
  return n ? `PR #${n}` : "Pull request";
};
const usd = (n: number) => `$${n.toFixed(2)}`;
const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";
/** "3 min ago", from the clock of `now`. */
function ago(at: string, now: Date): string {
  const min = Math.max(
    0,
    Math.round((now.getTime() - Date.parse(at)) / 60_000),
  );
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/** The answer to `command`, as Markdown. */
export function answerCommand(
  registry: Registry,
  command: Command,
  scope: CommandScope = {},
): string {
  const now = scope.now ?? new Date();
  const base =
    scope.links ??
    (registry.config.publicUrl ? registry.config.publicUrl : null);
  const itemRef = (id: number, title: string) =>
    base === null
      ? `#${id} ${title}`
      : `[#${id} ${title}](${base}/items/${id})`;
  const factoryId = scope.factoryId ?? undefined;
  const several = registry.factories.length > 1 && factoryId === undefined;
  switch (command.name) {
    case "inbox":
      return inbox(registry, factoryId, now, itemRef, several);
    case "prs":
      return prs(registry, factoryId, now);
    case "status":
      return status(registry, command.arg, itemRef);
    case "report":
      return report(registry, factoryId, now);
  }
}

function inbox(
  { store }: Registry,
  factoryId: number | undefined,
  now: Date,
  itemRef: (id: number, title: string) => string,
  several: boolean,
): string {
  const { entries, counts } = readInbox(store, { factoryId }, now);
  const other = counts.all - entries.length;
  const more = other
    ? `\n\n${other} more in the Inbox (budget holds, lessons or logins).`
    : "";
  if (!entries.length) return `Nothing needs you.${more}`;
  const lines = entries.map(
    (e) =>
      `- ${several && e.factory ? `${e.factory} · ` : ""}${itemRef(e.itemId, e.title)} · ${e.label || e.kind}: ${firstLine(e.summary)}`,
  );
  return `**Needs you (${entries.length})**\n${lines.join("\n")}${more}`;
}

function prs(
  { store, factories }: Registry,
  factoryId: number | undefined,
  now: Date,
): string {
  const repos = [
    ...new Set(
      factories
        .filter((f) => factoryId === undefined || f.record?.id === factoryId)
        .flatMap(
          (f) =>
            f.definition?.factory.repositories.map(
              (r) => `${r.owner}/${r.name}`,
            ) ?? [],
        ),
    ),
  ];
  if (!repos.length) return "No repository is set up in this factory.";
  const items = new Map(
    store
      .items({})
      .filter((i) => i.pr_url)
      .map((i) => [i.pr_url, i.id]),
  );
  const lines: string[] = [];
  const notes: string[] = [];
  let read: string | null = null;
  for (const repo of repos) {
    const model = openPrsModel(store, repo);
    if (model.error)
      notes.push(`${repo}: the last read failed (${firstLine(model.error)}).`);
    else if (!model.at) notes.push(`${repo}: not read yet.`);
    if (model.at && (!read || model.at < read)) read = model.at;
    if (model.truncated) notes.push(`${repo}: more open than listed.`);
    for (const pr of model.pullRequests) {
      const review = pr.reviewDecision
        ? pr.reviewDecision.toLowerCase().replaceAll("_", " ")
        : null;
      const item = items.get(pr.url);
      lines.push(
        `- [${pr.repo}#${pr.number} ${pr.title}](${pr.url}) · ${[
          pr.draft && "draft",
          `checks ${pr.checks}`,
          review,
          item !== undefined && `Work Item #${item}`,
        ]
          .filter(Boolean)
          .join(" · ")}`,
      );
    }
  }
  const head = lines.length
    ? `**Open pull requests (${lines.length})**${read ? ` · read ${ago(read, now)}` : ""}`
    : `No open pull requests${read ? ` (read ${ago(read, now)})` : ""}.`;
  return [head, ...lines, ...(notes.length ? ["", ...notes] : [])].join("\n");
}

function status(
  { store }: Registry,
  arg: string,
  itemRef: (id: number, title: string) => string,
): string {
  const id = /^#?(\d+)$/.exec(arg)?.[1];
  if (!id) return "Name the Work Item: /status #12.";
  const item = store.item(Number(id));
  if (!item) return `No Work Item #${id}.`;
  const runs = store.runs(item.id);
  const approvals = store.approvals(item.id);
  const link = linkOf(store, item);
  const state = stateLabel(item, itemView(item, runs, approvals, link));
  const waiting = inboxEntry(
    item,
    runs,
    approvals,
    store.messages(item.id),
    "",
    link,
  );
  return [
    `**${itemRef(item.id, item.title)}**`,
    `${state} · ${usd(item.cost_usd)} spent`,
    ...(waiting ? [`Waits on you: ${firstLine(waiting.summary)}`] : []),
    ...(item.pr_url ? [`[${prLabel(item.pr_url)}](${item.pr_url})`] : []),
  ].join("\n");
}

function report(
  { store }: Registry,
  factoryId: number | undefined,
  now: Date,
): string {
  const { stats, factories } = readReport(store, { factoryId }, now);
  return [
    "**Report**",
    `${stats.mergedToday} merged today · ${stats.waiting} waiting on you · ${stats.liveRuns} running · ${usd(stats.spentTodayUsd)} spent today${stats.capUsd === null ? "" : ` of ${usd(stats.capUsd)}`}`,
    ...(factories.length > 1
      ? factories.map((f) => `- ${f.name}: ${f.summary}`)
      : []),
  ].join("\n");
}
