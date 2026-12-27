// Bot commands (#181): questions about state answered from the read models,
// with no Run and nothing spent (ADR 0007 rule 8). The web composer, Slack
// and Telegram all answer them here, as Markdown each channel formats.
import { openPrsModel } from "../intake/pull-request-sweep.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { inboxEntry, readInbox } from "./inbox.ts";
import { itemView, linksOf, stateLabel } from "./items.ts";
import { readReport } from "./report.ts";

export type CommandName =
  | "inbox"
  | "prs"
  | "status"
  | "report"
  | "approve"
  | "answer"
  | "changes"
  | "stop";
export interface Command {
  name: CommandName;
  /** What follows the command, trimmed: "#12" for /status #12. */
  arg: string;
}

const COMMAND =
  /^\/(inbox|prs|status|report|approve|answer|changes|stop)(?:\s+([\s\S]*))?$/i;

/**
 * Every command a chat answers, for its menu (#181): Telegram's command list,
 * Slack's /nakara help. The web composer's list (web/lib/commands.ts) names
 * the same ones.
 */
export const CHAT_COMMANDS: { name: string; args: string; about: string }[] = [
  { name: "inbox", args: "", about: "What needs you" },
  { name: "prs", args: "", about: "Open pull requests" },
  { name: "status", args: "#id", about: "A Work Item's state" },
  { name: "report", args: "", about: "Today's numbers" },
  { name: "approve", args: "#id", about: "Approve its spec" },
  { name: "answer", args: "#id text", about: "Answer its question" },
  { name: "changes", args: "#id text", about: "Ask for changes to its spec" },
  { name: "stop", args: "#id", about: "Stop its running runs" },
  { name: "work", args: "", about: "Draft a Work Item from this Conversation" },
];

/** The commands that act on a Work Item (#181): its factory's members only. */
export const ACTIONS: ReadonlySet<CommandName> = new Set([
  "approve",
  "answer",
  "changes",
  "stop",
]);

/** The Work Item a command names first: "#12 text" or "12 text". */
export const itemOf = (arg: string): number | undefined => {
  const id = /^#?(\d+)(?:\s|$)/.exec(arg)?.[1];
  return id ? Number(id) : undefined;
};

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

type Registry = Pick<
  FactoryRegistry,
  "store" | "factories" | "config" | "default"
>;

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
    case "approve":
    case "answer":
    case "changes":
    case "stop":
      return act(registry, command, itemRef);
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
    ? `\n\n${other} more in the Inbox (such as budget holds, lessons, logins or proposed rules).`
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
  const links = linksOf(store, item);
  const state = stateLabel(item, itemView(item, runs, approvals, links));
  const waiting = inboxEntry(
    item,
    runs,
    approvals,
    store.messages(item.id),
    "",
    links,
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

/**
 * /approve, /answer and /stop (#181): the Inbox's own paths, so Policy
 * applies; a refusal is said, never thrown.
 */
function act(
  { store, default: factory }: Registry,
  { name, arg }: Command,
  itemRef: (id: number, title: string) => string,
): string {
  const id = itemOf(arg);
  if (id === undefined)
    return name === "answer" || name === "changes"
      ? `Name the Work Item: /${name} #12 <text>.`
      : `Name the Work Item: /${name} #12.`;
  const item = store.item(id);
  if (!item) return `No Work Item #${id}.`;
  const ref = itemRef(item.id, item.title);
  const text = arg.replace(/^#?\d+\s*/, "").trim();
  const pending = store.approvals(id).filter((a) => a.status === "pending");
  try {
    if (name === "stop") {
      const runs = store
        .runs(id)
        .filter((r) => r.status === "running")
        .filter((r) => factory.stopRun(r.id).ok);
      return runs.length
        ? `Stopped ${runs.length} run${runs.length === 1 ? "" : "s"} of ${ref}. It stays open; message it to go on.`
        : `Nothing runs in #${id}.`;
    }
    if (name === "approve") {
      const spec = pending.find((a) => a.kind === "spec");
      if (spec) {
        factory.answerApproval(spec.id, { approved: true, answer: text });
        return `Approved the spec of ${ref}.`;
      }
      if (pending.some((a) => a.kind === "question"))
        return `#${id} asks a question: answer it with /answer #${id} <text>.`;
      return `No spec waits on you in #${id}.`;
    }
    const spec = pending.find((a) => a.kind === "spec");
    const question = pending.find((a) => a.kind === "question");
    // Changes to a spec are asked for by name: an answer never rejects one.
    if (name === "changes") {
      if (!spec) return `No spec waits on you in #${id}.`;
      if (!text)
        return `Say what should change after the id: /changes #${id} <text>.`;
      factory.answerApproval(spec.id, { approved: false, answer: text });
      return `Asked for changes to the spec of ${ref}.`;
    }
    if (!question)
      return spec
        ? `A spec waits on #${id}: /approve #${id}, or /changes #${id} <what should change>.`
        : `No question waits on you in #${id}.`;
    if (!text) return `Write the answer after the id: /answer #${id} <text>.`;
    factory.answerApproval(question.id, { approved: false, answer: text });
    return `Answered ${ref}.`;
  } catch (error) {
    return `Not done: ${error instanceof Error ? error.message : String(error)}`;
  }
}
