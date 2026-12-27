import type { Action, AgentType, PolicyState } from "../domain/policy.ts";
import type { OfferLinks } from "../domain/offer-links.ts";
import type { OpenPullRequest } from "../orchestrator/open-pull-requests.ts";

export interface TurnSnapshot {
  foreman: string;
  policy: PolicyState;
  /** The Factory's `owner/name` repositories: Foreman URLs must belong to them. */
  repositories: string[];
  agents: {
    name: string;
    type: AgentType;
    description: string;
    spawnableBy?: string[] | undefined;
  }[];
  /** Agents that already have a conversation in this work item. */
  agentsWithSessions: string[];
}

export interface RecordedAction {
  action: Action;
  accepted: boolean;
  reason?: string;
}

/**
 * What a Foreman may read in a Conversation (ADR 0007): its factory's Work
 * Items and spend, taken when the turn starts. The conversation MCP server
 * answers only from it, so it can change nothing.
 */
/** What the Foreman offers to make a Work Item of (#145); the Operator decides. */
export interface WorkItemOffer {
  title: string;
  /**
   * The slug of the factory it is made in (#148); absent in offers before
   * linked ones, which are made in the answering Foreman's factory.
   */
  factory?: string;
  /** One of that factory's repositories, or null to leave it to triage. */
  repository: string | null;
  /** The Conversation summed up, as the Work Item's request. */
  summary: string;
  /** Whether it should start with a Spec (#180): large scope. Absent: no. */
  spec?: boolean;
  /**
   * Linked Work Items (#148, #46): entry 2 and later, each with the earlier
   * entries it waits for. Without `waitsFor`: the entry just above it, as in
   * offers from before #46.
   */
  waiting?: (Omit<WorkItemOffer, "waiting"> & OfferLinks)[];
}

export interface ConversationSnapshot {
  factory: { slug: string; name: string };
  /** The factory's repositories (owner/name), which an offer may name. */
  repositories: string[];
  /** Every factory, with its repositories, that a linked offer may name (#148). */
  factories?: { slug: string; repositories: string[] }[];
  /** Today's spend against the Daily Budget (UTC day); cap null: none. */
  dailyBudget: { capUsd: number | null; spentUsd: number };
  /** The factory's open Work Items and its latest closed ones, newest first. */
  items: {
    id: number;
    title: string;
    stage: string;
    status: string;
    repo: string | null;
    costUsd: number;
    budgetUsd: number;
    issueUrl: string | null;
    prUrl: string | null;
    createdAt: string;
    updatedAt: string;
    /** The first lines of the request. */
    request: string;
    /** The decision an open item waits on the Operator for, if any. */
    waitsOnOperator?: {
      kind: "spec" | "question";
      prompt: string;
      since: string;
    };
    /** Its latest Agent Run, when that failed and nothing has run since. */
    failedRun?: { agent: string; error: string };
    /** The Work Items it waits for that have not merged (#148, #46). */
    waitsFor?: number[];
  }[];
  agents: { name: string; type: AgentType; description: string }[];
  /**
   * GitHub as the GitHub poll last read it (#178): the open pull requests
   * of the factory's repositories, the ones it could not read, and the last
   * poll. readAt is the oldest read, null before any.
   */
  github?: {
    readAt: string | null;
    pullRequests: (OpenPullRequest & {
      /** The factory's Work Item whose Pull Request this is. */
      workItem: { id: number; title: string } | null;
    })[];
    unreadable: { repo: string; error: string }[];
    /** Repositories whose list reached gh's limit: more PRs may be open. */
    truncated?: string[];
    lastPoll: { at: string; error: string | null } | null;
  };
}
