import type { Approval, Message, Run, Store, WorkItem } from "../db.ts";
import type { AgentType } from "../domain/policy.ts";
import { itemConversation } from "./item-detail.ts";
import { type ItemViewDto, readActivity, refLabel, viewOf } from "./items.ts";

/** A work item as a post in its factory's Threads feed (#109, #124). */
export interface ThreadSummaryDto {
  /** Who started it: the requester, "Schedule" for an automation, else "You". */
  poster: string;
  /** The automation that started it, if any. */
  automation: string | null;
  createdAt: string;
  /** The first non-empty line of the request, at most 140 characters. */
  requestLine: string;
  repo: string | null;
  pr: { label: string; url: string; merged: boolean } | null;
  /** Distinct agents that ran on it, latest first, at most 4. */
  agents: { name: string; type: AgentType }[];
  /** What the item page's conversation shows after the request. */
  replies: number;
  lastReplyAt: string | null;
}

export type ThreadItemDto = ItemViewDto & { thread: ThreadSummaryDto };

export const SHOWN_AGENTS = 4;
const REQUEST_LINE = 140;

function requestLine(request: string): string {
  const line =
    request
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  return line.length > REQUEST_LINE
    ? `${line.slice(0, REQUEST_LINE - 1)}…`
    : line;
}

/** Pure: the summary of one work item; no clock, no I/O. */
export function threadSummary(
  item: WorkItem,
  runs: Run[],
  approvals: Approval[],
  messages: Message[],
): ThreadSummaryDto {
  // The same entries the item page shows, so feed and thread agree.
  const replies = itemConversation(item, runs, approvals, messages).slice(1);
  const agents: ThreadSummaryDto["agents"] = [];
  for (const run of runs
    .filter((r) => r.role === "agent")
    .sort((a, b) => b.started_at.localeCompare(a.started_at) || b.id - a.id)) {
    if (agents.length === SHOWN_AGENTS) break;
    if (!agents.some((a) => a.name === run.agent))
      agents.push({ name: run.agent, type: run.agent_type });
  }
  return {
    poster: item.requester ?? (item.source === "schedule" ? "Schedule" : "You"),
    automation: item.automation,
    createdAt: item.created_at,
    requestLine: requestLine(item.request),
    repo: item.repo,
    pr: item.pr_url
      ? {
          label: refLabel(item.pr_url, false),
          url: item.pr_url,
          merged: item.pr_merged === 1,
        }
      : null,
    agents,
    replies: replies.length,
    lastReplyAt: replies.at(-1)?.at ?? null,
  };
}

/**
 * The Activity list with a thread summary on each item. The summary reuses
 * the runs and approvals read for the item's view; only messages are added.
 */
export function readThreads(store: Store, factoryId?: number) {
  return readActivity(store, factoryId, threadOf(store));
}

const threadOf =
  (store: Store) => (item: WorkItem, runs: Run[], approvals: Approval[]) => ({
    thread: threadSummary(item, runs, approvals, store.messages(item.id)),
  });

/** One Work Item as a feed post: its view and thread summary (#234). */
export const threadItem = (store: Store, item: WorkItem): ThreadItemDto =>
  viewOf(store, item, threadOf(store));
