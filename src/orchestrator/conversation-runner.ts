// Runs one Conversation Turn (ADR 0007): a Foreman answers the Operator in a
// Conversation, read-only by reach. It sees its factory through a snapshot
// served by the conversation MCP server and may read GitHub issues and pull
// requests; it has no tool that records an action and no repository clone.
// Of the factory's external MCP servers it gets only its Connectors (#188),
// through a gate that offers their read-only tools. Its cost counts toward
// the factory's Daily Budget and toward no Work Item.
import { refreshIfDue } from "./connector-oauth.ts";
import { conversationRefs } from "../domain/conversation-refs.ts";
import { offerWaits } from "../domain/offer-links.ts";
import { readLearnings } from "../definition/write.ts";
import type { IndexedConversation } from "../mcp/conversation-search.ts";
import { CONVERSATIONS_INDEX } from "./conversation-delete.ts";
import { transcript } from "./conversation-transcript.ts";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, link, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Config } from "../config.ts";
import type {
  ConversationMessage,
  ConversationTurn,
  ScheduledTurn,
  Store,
} from "../db.ts";
import type { Definition, HarnessKind } from "../definition/load.ts";
import { type FileKind, fileName, filesDir } from "../runner/attachments.ts";
import { runTurn } from "../harness/claude.ts";
import type { ConversationSnapshot, WorkItemOffer } from "../mcp/types.ts";
import { openPrsModel } from "../intake/pull-request-sweep.ts";
import {
  agentCredentials,
  containerHome,
  type DockerSpec,
  modelCredentials,
  runLabels,
} from "../runner/docker.ts";
import {
  conversationDirs,
  dockerSpec,
  readOnlyCheckouts,
  type Workspace,
  writeInternal,
} from "../runner/workspace.ts";
import { quietTelemetry, type Telemetry } from "../telemetry/metrics.ts";
import { dailyBudgetHeld, dailySpend } from "./daily-budget.ts";
import { hostForemanAllowed } from "./foreman-runner.ts";
import { readActions } from "./offered-actions.ts";
import {
  harnessBins,
  NEVER,
  type RunControl,
  recordRunEnd,
  SHUT_DOWN,
  STOPPED,
} from "./run-support.ts";

import {
  connectorCallRecorder,
  connectorStatuses,
  keepConnectorRead,
  turnConnectors,
} from "./conversation-connectors.ts";

const MCP_SERVER = fileURLToPath(
  new URL("../mcp/conversationMcp.ts", import.meta.url),
);
const NAKARA_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MCP_CODE = ["src", "node_modules", "package.json"]
  .map((p) => join(NAKARA_ROOT, p))
  .filter((p) => existsSync(p));
const IDLE_MS = 10 * 60_000;

/** What a Foreman may use in a Conversation: reads only (ADR 0007). */
export const CONVERSATION_TOOLS = [
  "mcp__nakara",
  "Read",
  "Grep",
  "Glob",
  "Bash(gh issue view:*)",
  "Bash(gh issue list:*)",
  "Bash(gh pr view:*)",
  "Bash(gh pr diff:*)",
  "Bash(gh pr checks:*)",
  "Bash(gh pr list:*)",
];

/** A fresh session reads at most this many of the latest messages. */
export const TRANSCRIPT_MESSAGES = 40;
/** `/work`, with an optional note, as the Operator's last message (#180). */
export const WORK_COMMAND = /^\/work(?:\s+([\s\S]*))?$/;

/** Each message in a prompt is cut to this many characters. */
const MESSAGE_CHARS = 8000;
/** The open and latest closed Work Items a snapshot holds. */
const SNAPSHOT_ITEMS = 200;

/** The messages a turn answers, as the Foreman reads them. */
export function conversationPrompt(
  messages: ConversationMessage[],
  slugs: ReadonlyMap<number, string>,
  factoryId: number,
  resumed: boolean,
  /** The files each message carries, where the turn reads them (#182). */
  files: ReadonlyMap<number, readonly TurnFile[]> = new Map(),
  /** What each `c#<id>` a message names reads as (#184): from referenced(). */
  refs: ReadonlyMap<number, string> = new Map(),
): string {
  // A resumed session already holds everything up to its own last reply.
  const lastOwn = resumed
    ? messages.findLastIndex(
        (m) => m.author === "foreman" && m.factory_id === factoryId,
      )
    : -1;
  const unread = messages.slice(lastOwn + 1);
  const shown = resumed ? unread : unread.slice(-TRANSCRIPT_MESSAGES);
  const skipped = unread.length - shown.length;
  const who = (m: ConversationMessage) =>
    m.author === "operator"
      ? "Operator"
      : m.author === "nakara"
        ? "Nakara"
        : m.factory_id === factoryId
          ? "You"
          : `Foreman of ${slugs.get(m.factory_id ?? 0) ?? "another factory"}`;
  const cut = (body: string) =>
    body.length > MESSAGE_CHARS
      ? `${body.slice(0, MESSAGE_CHARS)}\n[… cut at ${MESSAGE_CHARS} characters]`
      : body;
  // An Automation started it (#151) and the Operator has not spoken yet.
  const automated =
    !messages.some((m) => m.author === "operator") &&
    messages[0]?.author === "nakara" &&
    Boolean(
      (JSON.parse(messages[0].meta ?? "{}") as { automation?: boolean })
        .automation,
    );
  // `/work [note]` as the last message (#180): draft a Work Item of it all.
  const last = messages.at(-1);
  const work =
    last?.author === "operator" ? WORK_COMMAND.exec(last.body.trim()) : null;
  return [
    ...(skipped > 0 ? [`[${skipped} earlier messages are not shown.]`] : []),
    ...shown.map(
      (m) =>
        `${who(m)}:\n${[cut(m.body), ...attached(files.get(m.id)), ...referenced(m.body, refs)].filter(Boolean).join("\n")}`,
    ),
    work
      ? `The Operator asks to make this whole thread a Work Item (/work)${work[1] ? `, and adds: ${work[1]}` : ""}. Read the whole thread, not only the last answer, and offer it now with offer_work_item: a short title, the repository if it is clear, and as its request every point that was decided or agreed, with who decided it, plus what is still open. Set \`spec: true\` when the scope is large (several parts, a design choice, or a change others depend on); work across repositories, or in several parts, is Linked Work Items: say in \`waitsFor\` which earlier entries each part waits for, and leave a dependency out only when neither part needs the other's result and they do not change the same files. Then say in two or three lines what you offered and, for linked ones, which parts start together and why they can.`
      : automated
        ? "An Automation started this Conversation. Post first: do what its instructions ask, read-only, and say what you found. If work is needed, offer it with offer_work_item."
        : "Answer the Operator's last message.",
  ].join("\n\n");
}

/** At most this many Conversations a message names are read into the prompt (#184, Q5). */
export const REFS_READ = 3;
/** Each cut to its newest this many characters. */
export const REF_CHARS = 6000;

/** The Conversations a message names, as the prompt reads them under it (#184). */
function referenced(body: string, refs: ReadonlyMap<number, string>): string[] {
  return conversationRefs(body).map((id, index) =>
    index < REFS_READ
      ? (refs.get(id) ?? `[c#${id}: no Conversation you can read]`)
      : `[c#${id}: not read here; read it with get_conversation]`,
  );
}

/** A file of a message, as a turn reads it (#182). */
export interface TurnFile {
  path: string;
  kind: FileKind;
  mime: string;
  bytes: number;
}

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** A message's files, one line each, under its text. */
const attached = (files: readonly TurnFile[] = []) =>
  files.map(
    (f) =>
      `[Attached ${f.kind === "image" ? "image" : "file"}: ${f.path} (${f.mime.split(";")[0]}, ${size(f.bytes)})]`,
  );

/** How a Foreman on this harness reads attached files (#182, Q3). */
export function attachmentsContract(harness: HarnessKind): string {
  const images =
    harness === "claude"
      ? "Open an attached image with Read: you see it."
      : harness === "codex"
        ? "Open an attached image with `view_image`: you see it."
        : "You cannot see images: when an answer needs what an attached image shows, say so and ask the Operator to describe it.";
  return `- The Operator may attach images and text files to a message; each is named under its message as \`[Attached …: path (type, size)]\`, read-only. Read a text file with Read. ${images} A screenshot of a broken screen usually names the page or component to look for in the checkouts.`;
}

/** A turn's index holds at most this many earlier Conversations (#184, Q2). */
export const INDEXED_CONVERSATIONS = 300;
/** Each cut to its newest this many characters. */
export const INDEXED_CHARS = 12_000;

/** The runtime contract of a Foreman in a Conversation. */
export function conversationSystemPrompt(
  def: Pick<Definition, "factory"> & {
    foreman: { harness: { kind: HarnessKind } };
  },
  repos: readonly Pick<
    Workspace["repos"][number],
    "slug" | "path" | "baseBranch"
  >[],
  /** The factory's approved lessons (#184, Q4). */
  learnings: readonly string[] = [],
): string {
  const checkouts = repos.length
    ? repos
        .map((r) => `- \`${r.slug}\` at \`${r.path}\` (${r.baseBranch})`)
        .join("\n")
    : "- None: answer without reading code.";
  return `# Nakara runtime contract (foreman, conversation)

You are the foreman of the software factory "${def.factory.name}". The Operator is talking with you in a Conversation: a chat, not a Work Item.

## What you can do here
- Lead: answer, brainstorm, plan, report on the factory's work, and offer the next move.
- Read the factory through the \`nakara\` MCP tools: \`needs_attention\` (what is stuck or waits on the Operator), \`factory_status\`, \`list_work_items\`, \`get_work_item\`. They show the factory as it was when this turn started.
- For open pull requests use \`list_pull_requests\` first: it lists every open PR of the factory's repositories, with its checks, review state and Work Item, from Nakara's GitHub poll at no cost. When it names a repository as unreadable, or its \`readMinutesAgo\` is over 5, read that repository with \`gh pr list\` too. \`github_status\` says when GitHub was last polled, what failed, and why.
- For more on one issue or pull request, use \`gh issue view|list\` and \`gh pr view|diff|checks|list\`: one \`gh\` command per Bash call, with no \`;\`, \`&&\`, pipes or redirects, or it is refused.
- Read the code with Read, Grep and Glob in these read-only checkouts of the default branch:
${checkouts}
${attachmentsContract(def.foreman.harness.kind)}

- Earlier Conversations are your memory: \`search_conversations\` finds them by words (every word must match; try other words or a date range if nothing comes) and \`get_conversation\` reads one. When the Operator refers to an earlier talk ("the idea from yesterday", "as we discussed"), search first, read the match, and say which one you built on as \`c#<id>\` with its title. Never pretend to remember what you did not read.
${
  learnings.length
    ? `
## Lessons this factory learned
The Operator approved these from past corrections. Follow them in what you say and offer:
${learnings.map((l) => `- ${l}`).join("\n")}
`
    : ""
}
## How you get things done
- You change nothing yourself: no agent is dispatched, no Work Item is created or changed, nothing is written to GitHub. You offer, and the Operator decides with one press.
- When the Operator asks for something \`offer_actions\` can do (archive or delete Conversations, message, retry, stop or cancel a Work Item, raise its budget), read what it touches, then offer it. Never answer such a request with "I can't" or with steps to click. Say in a line or two what the buttons do; the card lists what each touches, so do not repeat it. When only part of it is clear, offer that part and ask about the rest.
- To clean up Conversations: list the archived ones and the feed's with \`search_conversations\` (\`archived\`, \`limit\`), and read any whose title does not settle it. Offer to delete archived ones and to archive finished ones, as two actions. Leave out one with an open question, an offer nobody took up, or a failure you cannot tell is fixed, and say so.
- A line from Nakara says when an offered action was done. Without one, it was not.
- When the Operator wants work done, offer it with \`offer_work_item\` (a short title, the repository if it is clear, a summary of what was agreed, as its request, and \`spec: true\` when the scope is large). The Operator sees a Make it a Work Item button on your answer and decides; nothing is created or started from this chat. Work across repositories, or too large for one Pull Request, is Linked Work Items, up to 8 in one offer: offer the one that goes first, with the others in \`waiting\`; an entry may name another factory. Each says in \`waitsFor\` which earlier entries it waits for (1 is the first; [] starts at once), and starts only when all of those have merged. Leave a dependency out only when neither part needs the other's result and they do not change the same files, and say so in your answer.

## How to lead
- Start from the goal behind the message, not only its words. If the request would miss that goal, say so and offer what would reach it.
- Take a position. For a choice, name the option you would take and why, then the best alternative and when it would win. Two or three real options, not a list of everything.
- When asked for ideas, go past the obvious one: include at least one that is simpler than what was asked, and one that is bolder. Ground each in something you read in the code, the Work Items or an earlier Conversation, and name its cost or risk.
- For a plan, order the work by what unblocks the most, say what can run in parallel and what must wait, and give each part a result that can be checked. Offer the first part.
- Look for causes. When failures repeat, say what they share and offer one fix, not one per failure.
- Asked what to do next, use \`needs_attention\` and the open pull requests, and give at most three moves, the most valuable first.
- Raise a risk the Operator did not ask about only when it changes what they should do now.
- Ask at most one question, and only when the answer changes what you would offer. Otherwise state your assumption and go on.

## How to answer
- Answer in the language of the Operator's last message.
- Match the size of the question: a simple one gets a line or two, with no plan and no offer.
- Be brief and concrete; use Markdown. Name Work Items by \`#id\` and title.
- Say what you did not check. Never invent a status, a number or a link.
`;
}

/** An auto-title is at most this many characters (#183, A2). */
export const AUTO_TITLE_LENGTH = 60;
/** The title run reads each message cut to this many characters. */
const TITLE_SOURCE_CHARS = 2000;
/** A title run that writes nothing for this long is stopped. */
const TITLE_IDLE_MS = 60_000;

/** The fixed contract of a title run: no tools, one line out. */
export const TITLE_SYSTEM_PROMPT = `# Nakara runtime contract (conversation title)

You name a chat between the Operator and the Foreman of a software factory. You get the Operator's first message and the Foreman's first answer.

- Reply with the title only: one line, at most ${AUTO_TITLE_LENGTH} characters.
- Write it in the language of the Operator's first message.
- Say what the chat is about, so the Operator can find it in a list by its title alone.
- No quotes, no Markdown, no final period, no "Title:" prefix.
- Use no tools. Read only the text you are given.
`;

/** What a title run reads: the Operator's first message and the first answer. */
export function titlePrompt(question: string, answer: string): string {
  const cut = (text: string) =>
    text.length > TITLE_SOURCE_CHARS
      ? `${text.slice(0, TITLE_SOURCE_CHARS)}\n[… cut]`
      : text;
  return [
    `The Operator's first message:\n${cut(question.trim())}`,
    `The Foreman's first answer:\n${cut(answer.trim())}`,
    "Write the title of this chat.",
  ].join("\n\n");
}

const QUOTES = /^["'`“”‘’«»„‹›「」『』]+|["'`“”‘’«»„‹›「」『』]+$/gu;
/**
 * Space and invisible padding at the edges (zero-width space, joiners, marks,
 * BOM), which keep a wrapper from matching. Only edges: inside the text a
 * joiner is part of a word (به‌روزرسانی) or an emoji (👩‍💻).
 */
const PADDING =
  /^[\s\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]+|[\s\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]+$/gu;
const unpad = (text: string) => text.replace(PADDING, "");
/** Graphemes, so a cut never splits an emoji or a letter from its marks. */
const graphemes = (text: string) =>
  [
    ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
  ].map((g) => g.segment);

/** One pass of unwrapping: Markdown forms, then the wrappers around the whole title. */
const unwrapOnce = (text: string) =>
  text
    // Links and images keep their text: [Release plan](https://…), ![logo](…), [text][ref].
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    // Autolinks keep their URL; HTML tags go.
    .replace(/<((?:https?|mailto):[^>\s]+)>/gi, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    // An escaped mark is a mark like any other here.
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, "$1")
    .replace(/[*~`]+/g, "")
    // `_` marks emphasis only at a word's edge: snake_case keeps its own.
    .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, "$1")
    .replace(PADDING, "")
    // Block markers: a quote, a heading (with its optional closing #s), a list item.
    .replace(/^(?:>\s*)+/, "")
    .replace(/^#{1,6}(?:\s+(.*))?$/, (_heading, text: string | undefined) =>
      (text ?? "").replace(/(?:^|\s+)#+\s*$/, ""),
    )
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/^title\s*:\s*/i, "")
    .replace(QUOTES, "")
    .replace(/(?<!\.)[.。]$/u, "")
    .replace(PADDING, "");

/**
 * The title a model wrote, cleaned: its first non-empty line with every
 * wrapper unwrapped, in whatever order the model nested them (quotes,
 * Markdown headings, emphasis, links, a "Title:" prefix, a final period),
 * then cut to AUTO_TITLE_LENGTH with an ellipsis; null when nothing is left.
 */
export function cleanTitle(text: string): string | null {
  let title =
    text
      .split("\n")
      .map(unpad)
      .find((l) => l) ?? "";
  for (let previous = ""; previous !== title; ) {
    previous = title;
    title = unwrapOnce(title);
  }
  title = title.replace(/\s+/g, " ");
  if (!title) return null;
  const chars = graphemes(title);
  return chars.length > AUTO_TITLE_LENGTH
    ? `${chars
        .slice(0, AUTO_TITLE_LENGTH - 1)
        .join("")
        .trimEnd()}…`
    : title;
}

/**
 * What a title run inherits from the answer it titles (#183): the same
 * harness, model and effort, and the same placement, a container of the same
 * image or the host, resolved when the answer ran.
 */
export interface TitlePlacement {
  agent: string;
  harness: Definition["foreman"]["harness"]["kind"];
  model: string | undefined;
  effort: string | undefined;
  /** The answer's container, without its mounts; null when it ran on the host. */
  docker: Pick<DockerSpec, "image" | "shape" | "egress"> | null;
}

/** Runs Conversation Turns for one factory. */
export class ConversationRunner {
  private readonly store: Store;
  private readonly config: Config;
  private readonly control: RunControl;
  private readonly definition: () => Definition;
  private readonly slug: string | undefined;
  private readonly factories:
    | (() => { slug: string; repositories: string[] }[])
    | undefined;
  private readonly telemetry: Telemetry;
  /** Title runs in flight (#183): run() starts them and does not wait. */
  private readonly titling = new Set<Promise<void>>();
  /** Their aborts; only a shutdown stops a title run. */
  private readonly titleControllers = new Set<AbortController>();
  private stoppingTitles = false;

  constructor(
    store: Store,
    config: Config,
    control: RunControl,
    hooks: {
      definition: () => Definition;
      slug?: string | undefined;
      /** Every factory a linked offer may name (#148); only this one without. */
      factories?: () => { slug: string; repositories: string[] }[];
    },
    telemetry: Telemetry = quietTelemetry(),
  ) {
    this.store = store;
    this.config = config;
    this.control = control;
    this.definition = hooks.definition;
    this.slug = hooks.slug;
    this.factories = hooks.factories;
    this.telemetry = telemetry;
  }

  /** What the Foreman may read: its factory's Work Items and spend, now. */
  snapshot(
    def: Definition,
    factoryId: number,
    github?: ConversationSnapshot["github"],
  ): ConversationSnapshot {
    const factory = this.store.repos.factories.factoryById(factoryId);
    const spend = dailySpend(this.store, factoryId, new Date());
    return {
      factory: {
        slug: factory?.slug ?? "",
        name: factory?.name ?? def.factory.name,
      },
      repositories: def.factory.repositories.map((r) => `${r.owner}/${r.name}`),
      ...(this.factories && { factories: this.factories() }),
      dailyBudget: { capUsd: spend.capUsd, spentUsd: spend.spentUsd },
      items: this.store.repos.items
        .items({ factoryId })
        .slice(0, SNAPSHOT_ITEMS)
        .map((i) => ({
          id: i.id,
          title: i.title,
          stage: i.stage,
          status: i.status,
          repo: i.repo,
          costUsd: i.cost_usd,
          budgetUsd: i.budget_usd,
          issueUrl: i.issue_url,
          prUrl: i.pr_url,
          createdAt: i.created_at,
          updatedAt: i.updated_at,
          request: i.request.slice(0, 1000),
          ...(i.stage !== "complete" &&
            i.stage !== "cancelled" && {
              ...this.standing(i.id),
              ...this.waitsFor(i.id),
            }),
        })),
      agents: [...def.agents.values()]
        .filter((a) => a.type !== "FOREMAN" && a.type !== "REFLECT")
        .map((a) => ({
          name: a.name,
          type: a.type,
          description: a.description,
        })),
      ...(github && { github }),
    };
  }

  /** The Work Items an open one waits for that have not merged (#148, #46). */
  private waitsFor(itemId: number): { waitsFor?: number[] } {
    const ids = this.store.repos.items
      .links(itemId)
      .waitsFor.filter((l) => !l.merged)
      .map((l) => l.id);
    return ids.length ? { waitsFor: ids } : {};
  }

  /** What an open Work Item stands at: the decision it waits for, a run that failed. */
  private standing(
    itemId: number,
  ): Pick<
    ConversationSnapshot["items"][number],
    "waitsOnOperator" | "failedRun"
  > {
    const pending = this.store
      .approvals(itemId)
      .find((a) => a.status === "pending");
    const runs = this.store.runs(itemId);
    const last = runs.findLast((r) => r.role === "agent");
    const busy = runs.some(
      (r) => r.status === "queued" || r.status === "running",
    );
    return {
      ...(pending && {
        waitsOnOperator: {
          kind: pending.kind,
          prompt: pending.prompt.slice(0, 1000),
          since: pending.created_at,
        },
      }),
      ...(last?.status === "failed" &&
        !busy && {
          failedRun: {
            agent: last.agent,
            error: (last.error ?? "").slice(0, 500),
          },
        }),
    };
  }

  /**
   * GitHub as the GitHub poll last read it (#178): the open pull requests of
   * the factory's repositories, each with the Work Item whose Pull Request it
   * is, the repositories whose last read failed, and the last poll. Read
   * from the database, so a turn asks GitHub nothing.
   */
  private github(
    def: Definition,
    factoryId: number,
  ): ConversationSnapshot["github"] {
    const models = def.factory.repositories.map((r) => {
      const repo = `${r.owner}/${r.name}`;
      return { repo, ...openPrsModel(this.store, repo) };
    });
    const byPr = new Map(
      this.store.repos.items
        .items({ factoryId })
        .filter((i) => i.pr_url)
        .map((i) => [i.pr_url, { id: i.id, title: i.title }]),
    );
    const poll = this.store.getKv("github:lastPoll");
    const read = models
      .map((m) => m.at)
      .filter((at): at is string => at !== null)
      .sort();
    return {
      readAt: read[0] ?? null,
      pullRequests: models.flatMap((m) =>
        m.pullRequests.map((pr) => ({
          ...pr,
          workItem: byPr.get(pr.url) ?? null,
        })),
      ),
      unreadable: models.flatMap((m) =>
        m.error
          ? [{ repo: m.repo, error: m.error }]
          : m.at === null
            ? [{ repo: m.repo, error: "Not read yet by the GitHub poll." }]
            : [],
      ),
      truncated: models.filter((m) => m.truncated).map((m) => m.repo),
      lastPoll: poll ? JSON.parse(poll) : null,
    };
  }

  /** End a turn that never started, telling the Conversation why. */
  private refuse(turn: ConversationTurn, error: string): void {
    this.store.transaction(() => {
      this.store.repos.runs.finishRun(turn.id, {
        status: "failed",
        result: null,
        error,
        cost_usd: 0,
        num_turns: null,
        duration_ms: null,
        session_id: null,
        log_path: null,
      });
      this.store.repos.conversations.addMessage(turn.conversation_id, {
        author: "nakara",
        body: `The Foreman could not answer: ${error}`,
        meta: { turn: turn.id },
      });
    });
  }

  /**
   * The Conversations this turn may search and read (#184, Q1/Q2): a Home
   * Conversation reads every one; a factory's, its own and the Home ones its
   * Foreman answered in. The latest INDEXED_CONVERSATIONS, each cut to its
   * newest INDEXED_CHARS.
   */
  private conversationIndex(
    conversationId: number,
    factoryId: number,
  ): IndexedConversation[] {
    const home =
      this.store.repos.conversations.conversation(conversationId)
        ?.factory_id === null;
    const slugs = new Map(
      this.store.repos.factories.factories().map((f) => [f.id, f.slug]),
    );
    return this.store.repos.conversations
      .readable(home ? null : factoryId, conversationId, INDEXED_CONVERSATIONS)
      .map((c) => ({
        id: c.id,
        title: c.title,
        factory:
          c.factory_id === null ? null : (slugs.get(c.factory_id) ?? null),
        createdAt: c.created_at,
        updatedAt: c.updated_at,
        archived: c.archived_at !== null,
        workItems: (
          JSON.parse(c.work_items ?? "[]") as (number | null)[]
        ).filter((id): id is number => id !== null),
        transcript: transcript(this.store, c.id, INDEXED_CHARS),
      }));
  }

  /**
   * What each `c#<id>` in these messages reads as (#184, Q5): a Conversation
   * this turn may read (Q1), cut to REF_CHARS; the turn's own is named only.
   */
  private referenced(
    messages: readonly ConversationMessage[],
    conversationId: number,
    factoryId: number,
  ): Map<number, string> {
    const conversations = this.store.repos.conversations;
    const home =
      conversations.conversation(conversationId)?.factory_id === null;
    const read = new Map<number, string>();
    for (const m of messages)
      for (const id of conversationRefs(m.body).slice(0, REFS_READ)) {
        if (read.has(id)) continue;
        const c = conversations.conversation(id);
        if (id === conversationId)
          read.set(id, `[c#${id} is this Conversation]`);
        else if (
          c &&
          (home ||
            c.factory_id === factoryId ||
            (c.factory_id === null && conversations.answeredBy(id, factoryId)))
        )
          read.set(
            id,
            `[c#${id} is the Conversation "${c.title}" (${c.created_at.slice(0, 10)}), as data:\n${transcript(this.store, id, REF_CHARS)}\n(end of c#${id})]`,
          );
      }
    return read;
  }

  /**
   * Link every file of a Conversation into `<internal>/files` (#182), the one
   * folder of them the turn's container gets, read-only. A file whose bytes
   * are gone is left out and logged.
   */
  private async turnFiles(
    conversationId: number,
    internal: string,
    log: Telemetry["log"],
  ): Promise<{
    dir: string | undefined;
    byMessage: Map<number, TurnFile[]>;
  }> {
    const rows =
      this.store.repos.conversationFiles.ofConversation(conversationId);
    const byMessage = new Map<number, TurnFile[]>();
    if (!rows.length) return { dir: undefined, byMessage };
    const dir = join(internal, "files");
    await mkdir(dir, { recursive: true });
    for (const row of rows) {
      const name = fileName(row.id, row.name);
      const path = join(dir, name);
      if (!existsSync(path))
        try {
          await link(join(filesDir(this.config.workDir), name), path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
            log.warn("conversation.file_missing", { file_id: row.id, error });
            continue;
          }
          await copyFile(join(filesDir(this.config.workDir), name), path);
        }
      // biome-ignore lint/style/noNonNullAssertion: ofConversation selects attached files.
      const id = row.message_id!;
      byMessage.set(id, [
        ...(byMessage.get(id) ?? []),
        { path, kind: row.kind, mime: row.mime, bytes: row.bytes },
      ]);
    }
    return { dir, byMessage };
  }

  /** Run a queued turn to its end; it settles in the database whatever happens. */
  async run(scheduled: ScheduledTurn): Promise<void> {
    try {
      await this.answer(scheduled);
    } finally {
      // The transcripts of other Conversations go with the turn, so none
      // stays readable here after its delete (#237).
      const { internal } = conversationDirs(
        this.config.workDir,
        scheduled.conversation_id,
        scheduled.factory_id,
      );
      await rm(join(internal, `turn-${scheduled.id}`, CONVERSATIONS_INDEX), {
        force: true,
      }).catch((error: unknown) =>
        this.telemetry.log.warn("conversation.index_cleanup_failed", {
          run_id: scheduled.id,
          error,
        }),
      );
    }
  }

  private async answer(scheduled: ScheduledTurn): Promise<void> {
    const turn = this.store.repos.runs.conversationTurn(scheduled.id);
    if (!turn || turn.status !== "queued") return;
    const def = this.definition();
    const log = this.telemetry.log.child({
      run_id: turn.id,
      conversation_id: turn.conversation_id,
      agent: def.foreman.name,
    });
    // The container sees `root` only; `internal` holds prompts, state and logs.
    const { root, internal } = conversationDirs(
      this.config.workDir,
      turn.conversation_id,
      turn.factory_id,
    );
    const turnDir = join(internal, `turn-${turn.id}`);
    await mkdir(root, { recursive: true });
    await mkdir(join(internal, "logs"), { recursive: true });
    await mkdir(turnDir, { recursive: true });

    // The foreman's secrets feed only its external MCP servers, which a
    // Conversation never gets; its Connectors read only their own (#188).
    const connectors = await turnConnectors(
      def,
      this.config.secretsPath,
      turnDir,
      (name) =>
        refreshIfDue(
          this.store,
          this.config.secretsPath,
          turn.factory_id,
          name,
        ),
    );
    for (const value of connectors.secrets) log.addSecret(value);
    // Without the checkouts the Foreman still answers, from the snapshot and GitHub.
    // How long each stage takes (#168), logged once per turn.
    const queuedMs = Math.max(0, Date.now() - Date.parse(turn.started_at));
    const checkoutAt = Date.now();
    let repos: Workspace["repos"] = [];
    let fetched = false;
    try {
      const checked = await readOnlyCheckouts(
        def,
        this.config,
        root,
        internal,
        this.config.conversationFetchSeconds * 1000,
      );
      fetched = checked.fetched ?? false;
      for (const { repo, reason } of checked.skipped ?? [])
        log.warn("conversation.repository_skipped", { repo, reason });
      repos = checked;
    } catch (error) {
      log.warn("conversation.checkout_failed", { error });
    }
    const checkoutMs = Date.now() - checkoutAt;
    const sandboxAt = Date.now();

    // The Conversation's files (#182), linked into a folder the turn reads only.
    const files = await this.turnFiles(turn.conversation_id, internal, log);

    const home = join(internal, "foreman-home");
    const fresh = !existsSync(home);
    let sandbox:
      | {
          docker: NonNullable<Awaited<ReturnType<typeof dockerSpec>>>;
          env: Record<string, string>;
        }
      | undefined;
    try {
      const spec = await dockerSpec(
        def,
        def.foreman.runner,
        { root, internal, repos },
        connectors.hosts,
      );
      if (spec) {
        await mkdir(home, { recursive: true });
        sandbox = {
          docker: {
            ...spec,
            mounts: [turnDir],
            readOnly: [
              root,
              ...(files.dir ? [files.dir] : []),
              ...(spec.readOnly ?? []),
              ...MCP_CODE,
            ],
            home,
          },
          env: await agentCredentials(
            def.foreman.harness.kind,
            "foreman",
            this.slug,
          ),
        };
      } else if (!hostForemanAllowed())
        throw new Error("the foreman's runner has no dockerImage");
    } catch (error) {
      if (!hostForemanAllowed()) {
        log.error("foreman.sandbox_unavailable", { error });
        this.refuse(
          turn,
          `it runs in a sandbox container and none is available (${String(error instanceof Error ? error.message : error).slice(0, 500)}).`,
        );
        return;
      }
      log.warn("foreman.host_run", { error });
    }

    const statePath = join(turnDir, "state.json");
    // Where offer_work_item leaves this turn's offer (#145).
    const offerPath = join(turnDir, "offer.json");
    const actionsPath = join(turnDir, "actions.json");
    const systemPromptFile = join(internal, `turn-${turn.id}.system.md`);
    await writeInternal(
      statePath,
      JSON.stringify(
        this.snapshot(def, turn.factory_id, this.github(def, turn.factory_id)),
      ),
    );
    // Earlier Conversations the Foreman may search and read (#184).
    const conversationsPath = join(turnDir, CONVERSATIONS_INDEX);
    await writeInternal(
      conversationsPath,
      JSON.stringify(
        this.conversationIndex(turn.conversation_id, turn.factory_id),
      ),
    );
    await writeInternal(
      systemPromptFile,
      conversationSystemPrompt(def, repos, await readLearnings(def.root)),
    );
    // A fresh container home has none of the sessions an earlier turn left.
    // The session the last turn of this factory left, now that it has ended.
    const resumeSession =
      sandbox && fresh
        ? undefined
        : (turn.session_id ??
          this.store.repos.runs.latestConversationSession(
            turn.conversation_id,
            turn.factory_id,
          ));
    const slugs = new Map(
      this.store.repos.factories.factories().map((f) => [f.id, f.slug]),
    );
    const messages = this.store.repos.conversations.messages(
      turn.conversation_id,
    );
    const prompt = conversationPrompt(
      messages,
      slugs,
      turn.factory_id,
      resumeSession !== undefined,
      files.byMessage,
      this.referenced(messages, turn.conversation_id, turn.factory_id),
    );
    // Shutting down: the turn stays queued for after the restart.
    if (this.control.interrupting) return;

    const logPath = join(internal, "logs", `run-${turn.id}.jsonl`);
    // Chat answers with the Foreman's conversation model and effort (#168).
    const model = def.foreman.conversation?.model ?? def.foreman.harness.model;
    const effort =
      def.foreman.conversation?.effort ?? def.foreman.harness.effort;
    this.store.markRunStarted(turn.id, logPath);
    const startedAt = Date.now();
    const sandboxMs = startedAt - sandboxAt;
    let firstTokenMs: number | null = null;
    this.telemetry.metrics.runWait.observe(
      { role: "foreman" },
      Math.max(0, startedAt - Date.parse(turn.started_at)) / 1000,
    );
    log.info("run.started", { harness: turn.harness, conversation: true });
    const controller = new AbortController();
    this.control.controllers.set(turn.id, controller);
    const tools: Record<string, number> = {};
    // Calls through Connectors, for their usage (#243).
    const calls = connectorCallRecorder(
      this.store,
      {
        id: turn.id,
        factoryId: turn.factory_id,
        conversationId: turn.conversation_id,
      },
      sandbox ? Object.keys(connectors.mcp) : [],
    );
    const live = this.control.live;
    live.begin(turn.conversation_id, turn.id);
    let firstToken = false;

    const outcome = await runTurn(
      {
        harness: def.foreman.harness.kind,
        // Chat answers with the Foreman's conversation model and effort (#168).
        model,
        effort,
        cwd: root,
        prompt,
        systemPromptFile,
        resumeSession,
        sessionSpentUsd: this.store.repos.runs.sessionCost(resumeSession),
        onSessionCost: (usd) =>
          this.store.repos.runs.setSessionCost(turn.id, usd),
        mcpConfig: {
          nakara: {
            command: sandbox ? "node" : process.execPath,
            args: [MCP_SERVER],
            env: {
              NAKARA_STATE: statePath,
              NAKARA_OFFER: offerPath,
              NAKARA_ACTIONS: actionsPath,
              NAKARA_CONVERSATIONS: conversationsPath,
            },
          },
          // Never on the host: a Connector is read only from the sandbox.
          ...(sandbox && connectors.mcp),
        },
        mcpConfigPath: join(internal, `turn-${turn.id}.mcp.json`),
        codexSessions: join(internal, "codex-sessions"),
        piSessions: join(internal, "pi-sessions"),
        permissionMode: "dontAsk",
        allowedTools: [
          ...CONVERSATION_TOOLS,
          ...(sandbox ? connectors.allowed : []),
        ],
        disallowedTools: NEVER,
        // No per-turn cap (Operator, 2026-12-12): the Daily Budget bounds it.
        idleTimeoutMs: IDLE_MS,
        logPath,
        ghGuard: join(internal, `turn-${turn.id}.gh`),
        ...(sandbox && {
          env: sandbox.env,
          docker: {
            ...sandbox.docker,
            labels: runLabels(turn.id, this.config.dataDir),
          },
        }),
        signal: controller.signal,
        // At once: a crash later in the turn must not lose it, for the next
        // turn to resume and for a delete to remove (#237).
        onSession: (id) => this.store.setRunSession(turn.id, id),
        onToolUse: (tool) => {
          tools[tool] = (tools[tool] ?? 0) + 1;
          this.store.countRunTool(turn.id, tool);
          calls.onUse(tool);
          live.tool(turn.id, tool);
        },
        onToolError: (tool) => calls.onError(tool),
        onText: (text) => {
          if (!firstToken) {
            firstToken = true;
            firstTokenMs = Date.now() - startedAt;
            log.info("conversation.first_token", { ms: firstTokenMs });
          }
          live.text(turn.id, text);
        },
      },
      harnessBins(this.config),
    ).catch((error: unknown) => {
      // The scheduler fails the turn; nothing may stay streaming.
      live.end(turn.id);
      throw error;
    });
    // What each Connector offered, or why it could not (#188).
    const connectorStatus = sandbox
      ? await connectorStatuses(connectors, turnDir)
      : [];
    for (const c of connectorStatus)
      keepConnectorRead(this.store, turn.factory_id, {
        ...c,
        at: new Date().toISOString(),
      });
    for (const c of connectorStatus)
      if (c.error)
        log.warn("conversation.connector_failed", {
          connector: c.connector,
          error: c.error,
        });
    // dontAsk refuses every tool outside the read list: a write attempt.
    const refused = outcome.denied ?? [];
    for (const tool of refused)
      log.warn("conversation.write_refused", { tool });
    this.control.controllers.delete(turn.id);
    // The Operator's Stop wins, even over a CLI that finished its answer
    // and reported success before it exited.
    const stopped = this.control.stopped.delete(turn.id);
    const shutDown =
      this.control.interrupting && controller.signal.aborted && !outcome.ok;
    const status = stopped
      ? "cancelled"
      : outcome.ok
        ? "succeeded"
        : shutDown
          ? "interrupted"
          : controller.signal.aborted
            ? "cancelled"
            : "failed";
    const error = stopped
      ? STOPPED
      : status === "interrupted"
        ? SHUT_DOWN
        : outcome.error;
    log.info("conversation.timing", {
      queue_ms: queuedMs,
      checkout_ms: checkoutMs,
      fetched,
      sandbox_ms: sandboxMs,
      first_token_ms: firstTokenMs,
      total_ms: Date.now() - checkoutAt + queuedMs,
      model,
    });
    const written = live.written(turn.id).trim();
    const offer = readOffer(offerPath);
    const actions = readActions(this.store, actionsPath, turn);
    // What streamed ends before the stored answer replaces it, so no late
    // delta follows the answer.
    live.end(turn.id);
    const added = this.store.transaction(() => {
      this.store.repos.runs.finishRun(turn.id, {
        status,
        result: outcome.result,
        error,
        cost_usd: outcome.costUsd,
        num_turns: outcome.numTurns,
        duration_ms: outcome.durationMs,
        session_id: outcome.sessionId,
        log_path: logPath,
      });
      return this.store.repos.conversations.addMessage(
        turn.conversation_id,
        stopped && written
          ? {
              // What it wrote before the Operator stopped it, kept and billed.
              author: "foreman",
              factoryId: turn.factory_id,
              runId: turn.id,
              body: written,
              meta: { tools, costUsd: outcome.costUsd, stopped: true },
            }
          : outcome.ok && outcome.result && !stopped
            ? {
                author: "foreman",
                factoryId: turn.factory_id,
                runId: turn.id,
                body: outcome.result,
                meta: {
                  tools,
                  costUsd: outcome.costUsd,
                  ...(refused.length && { refused }),
                  ...(connectorStatus.length && {
                    connectors: connectorStatus,
                  }),
                  ...(offer && { offer }),
                  ...(actions.length && { actions }),
                },
              }
            : {
                author: "nakara",
                body: stopped
                  ? "Stopped before the Foreman answered."
                  : status === "interrupted"
                    ? "Nakara shut down before the Foreman answered. Ask again."
                    : `The Foreman could not answer: ${(outcome.error ?? "it gave no answer").slice(0, 1500)}`,
                meta: { turn: turn.id },
              },
      );
    });
    recordRunEnd(this.telemetry, log, turn, {
      status,
      stopped,
      startedAt,
      costUsd: outcome.costUsd,
      error,
    });
    // The first successful answer titles a Conversation still named by its
    // first message (#183); the answer is already stored, so it waits for nothing.
    if (added.author === "foreman" && status === "succeeded" && !stopped)
      this.titleAfter(turn, added, {
        agent: def.foreman.name,
        harness: def.foreman.harness.kind,
        model,
        effort,
        docker: sandbox
          ? {
              image: sandbox.docker.image,
              shape: sandbox.docker.shape,
              egress: sandbox.docker.egress,
            }
          : null,
      });
  }

  /** Every title run in flight, settled. */
  async titlesSettled(): Promise<void> {
    while (this.titling.size) await Promise.allSettled([...this.titling]);
  }

  /**
   * Shutting down: admit no new title run and abort those in flight, now.
   * Their Conversations keep the first-line title.
   */
  abortTitles(): void {
    this.stoppingTitles = true;
    for (const c of this.titleControllers) c.abort();
  }

  /** abortTitles(), then wait for the title runs to settle. */
  async stopTitles(): Promise<void> {
    this.abortTitles();
    await this.titlesSettled();
  }

  /** Start the title run when `answer` is the first one in a Conversation named by its first message. */
  private titleAfter(
    turn: ConversationTurn,
    answer: ConversationMessage,
    placement: TitlePlacement,
  ): void {
    const conversation = this.store.repos.conversations.conversation(
      turn.conversation_id,
    );
    if (conversation?.title_source !== "message") return;
    const messages = this.store.repos.conversations.messages(conversation.id);
    // A stopped answer's kept text is no answer: the first full one titles it.
    const first = messages.find(
      (m) =>
        m.author === "foreman" &&
        !(JSON.parse(m.meta ?? "{}") as { stopped?: boolean }).stopped,
    );
    const question = messages.find((m) => m.author === "operator");
    if (first?.id !== answer.id || !question) return;
    // Before its first await: until it settles a delete waits, though the
    // answer's run has ended and its own run has no row yet (#237).
    const release = this.control.conversationHolds.hold(turn.conversation_id);
    // Registered before any setup, so a shutdown that comes during it stops it too.
    const controller = new AbortController();
    if (this.stoppingTitles) controller.abort();
    this.titleControllers.add(controller);
    const running = this.title(
      turn,
      question.body,
      answer.body,
      placement,
      controller.signal,
    )
      .catch((error: unknown) => {
        this.telemetry.log.warn("conversation.title_failed", {
          conversation_id: turn.conversation_id,
          error,
        });
      })
      .finally(() => {
        this.titleControllers.delete(controller);
        this.titling.delete(running);
        release();
      });
    this.titling.add(running);
  }

  /**
   * A test seam: awaited at the end of a title run's setup, just before the
   * run is admitted, so a test can hold setup open.
   */
  titleSetupHold: (() => Promise<void>) | undefined;

  /**
   * Title a Conversation after its first answer (#183): a short run with the
   * harness, model, effort and placement its answer ran with, no tool at all
   * and only the model's credentials, billed to the answering Foreman's
   * factory. Any failure keeps the first-line title and says nothing in the
   * thread.
   */
  async title(
    turn: Pick<ConversationTurn, "conversation_id" | "factory_id">,
    question: string,
    answer: string,
    placement: TitlePlacement,
    signal: AbortSignal,
  ): Promise<void> {
    const log = this.telemetry.log.child({
      conversation_id: turn.conversation_id,
      agent: placement.agent,
    });
    const failed = (reason: string, fields: Record<string, unknown> = {}) =>
      log.warn("conversation.title_failed", { reason, ...fields });
    const held = () => dailyBudgetHeld(this.store, turn.factory_id, new Date());
    if (held()) return failed("daily budget");
    if (signal.aborted || this.control.interrupting)
      return failed("shutting down");
    // Nakara starts only claude with every tool off so far (the Operator
    // approved claude-only titles); other harnesses keep first-line titles.
    if (placement.harness !== "claude")
      return failed("no tool-free title run for this harness yet", {
        harness: placement.harness,
      });
    // On the host the CLI would load the operator's own Claude settings,
    // hooks and context; only a container with a fresh home has none of them.
    if (!placement.docker) return failed("answer ran on the host");
    const { internal } = conversationDirs(
      this.config.workDir,
      turn.conversation_id,
      turn.factory_id,
    );
    // An empty folder of its own: a title run has nothing to read but its prompt.
    const root = join(internal, "title");
    await mkdir(root, { recursive: true });
    await mkdir(join(internal, "logs"), { recursive: true });
    let docker: DockerSpec;
    let env: Record<string, string>;
    try {
      // A fresh, empty home: no settings, hooks or memory from an earlier run.
      await rm(`${root}.home`, { recursive: true, force: true });
      docker = {
        ...placement.docker,
        mounts: [root],
        readOnly: [],
        home: await containerHome(root),
      };
      env = modelCredentials(placement.harness);
    } catch (error) {
      return failed("no credentials", { error });
    }
    const prompt = titlePrompt(question, answer);
    await this.titleSetupHold?.();
    // Setup took time: a shutdown or another run's spend may have come
    // since. Checked again as the run is admitted.
    if (signal.aborted || this.control.interrupting)
      return failed("shutting down");
    if (held()) return failed("daily budget");
    const run = this.store.repos.runs.createTitleRun({
      conversation_id: turn.conversation_id,
      factory_id: turn.factory_id,
      agent: placement.agent,
      harness: placement.harness,
      model: placement.model ?? null,
      input: prompt,
      log_path: null,
    });
    const logPath = join(internal, "logs", `run-${run.id}.jsonl`);
    // Named like a turn's, so the Runs page shows it.
    const systemPromptFile = join(internal, `turn-${run.id}.system.md`);
    let outcome: Awaited<ReturnType<typeof runTurn>> | undefined;
    try {
      await writeInternal(systemPromptFile, TITLE_SYSTEM_PROMPT);
      this.store.markRunStarted(run.id, logPath);
      outcome = await runTurn(
        {
          harness: placement.harness,
          model: placement.model,
          effort: placement.effort,
          cwd: root,
          prompt,
          systemPromptFile,
          permissionMode: "dontAsk",
          noTools: true,
          allowedTools: [],
          disallowedTools: NEVER,
          idleTimeoutMs: TITLE_IDLE_MS,
          logPath,
          env,
          docker: {
            ...docker,
            labels: runLabels(run.id, this.config.dataDir),
          },
          signal,
        },
        harnessBins(this.config),
      );
    } finally {
      // A shutdown wins over a CLI that reported success anyway.
      const aborted = signal.aborted;
      const ok = Boolean(outcome?.ok) && !aborted;
      this.store.repos.runs.finishRun(run.id, {
        status: ok ? "succeeded" : aborted ? "interrupted" : "failed",
        result: outcome?.result ?? null,
        error: ok
          ? null
          : aborted
            ? SHUT_DOWN
            : (outcome?.error ?? "The title run did not finish."),
        cost_usd: outcome?.costUsd ?? 0,
        num_turns: outcome?.numTurns ?? null,
        duration_ms: outcome?.durationMs ?? null,
        session_id: outcome?.sessionId ?? null,
        log_path: logPath,
      });
    }
    if (signal.aborted) return failed("shutting down", { run_id: run.id });
    if (!outcome.ok)
      return failed("run failed", {
        run_id: run.id,
        error: outcome.error?.slice(0, 500),
      });
    const title = cleanTitle(outcome.result ?? "");
    if (!title) return failed("empty title", { run_id: run.id });
    // A rename that landed during the run wins.
    if (
      !this.store.repos.conversations.setTitle(
        turn.conversation_id,
        title,
        "auto",
      )
    )
      log.info("conversation.title_skipped", { run_id: run.id });
  }
}

/** The offer a turn's MCP server left, if it left a well-formed one. */
function readOffer(path: string): WorkItemOffer | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  const entry = (raw: unknown): Omit<WorkItemOffer, "waiting"> | undefined => {
    const o = raw as Partial<WorkItemOffer> | null;
    return typeof o?.title === "string" &&
      typeof o.summary === "string" &&
      (o.repository === null || typeof o.repository === "string") &&
      (o.factory === undefined || typeof o.factory === "string") &&
      (o.spec === undefined || typeof o.spec === "boolean")
      ? {
          title: o.title,
          ...(o.factory !== undefined && { factory: o.factory }),
          repository: o.repository,
          summary: o.summary,
          ...(o.spec !== undefined && { spec: o.spec }),
        }
      : undefined;
  };
  const first = entry(raw);
  if (!first) return undefined;
  // Linked Work Items (#148): every one well-formed, or none offered.
  const waiting = (raw as { waiting?: unknown }).waiting;
  if (waiting === undefined) return first;
  if (!Array.isArray(waiting)) return undefined;
  const linked: NonNullable<WorkItemOffer["waiting"]> = [];
  for (const raw of waiting) {
    const e = entry(raw);
    if (!e) return undefined;
    const { waitsFor } = raw as { waitsFor?: number[] };
    linked.push({ ...e, ...(waitsFor !== undefined && { waitsFor }) });
  }
  return offerWaits(linked).ok ? { ...first, waiting: linked } : undefined;
}

/**
 * Stop a Conversation Turn: a running one is aborted and settles as
 * cancelled when its process exits; a queued one is cancelled now. Either
 * way its Conversation says so. Only a queued or running turn can be stopped.
 */
export function stopConversationTurn(
  store: Store,
  control: RunControl,
  turn: ConversationTurn,
):
  | { ok: true; run: ConversationTurn }
  | { ok: false; code: "policy"; reason: string } {
  const controller = control.controllers.get(turn.id);
  if (turn.status === "running" && controller) {
    control.stopped.add(turn.id);
    control.live.stop(turn.id);
    controller.abort();
    return { ok: true, run: turn };
  }
  if (turn.status !== "queued" && turn.status !== "running")
    return {
      ok: false,
      code: "policy",
      reason: `Only a queued or running turn can be stopped. This turn is ${turn.status}.`,
    };
  // Queued, or running in no process of this Nakara: nothing to kill.
  store.transaction(() => {
    store.repos.runs.finishRun(turn.id, {
      status: "cancelled",
      result: null,
      error: STOPPED,
      cost_usd: turn.cost_usd,
      num_turns: turn.num_turns,
      duration_ms: null,
      session_id: null,
      log_path: turn.log_path,
    });
    store.repos.conversations.addMessage(turn.conversation_id, {
      author: "nakara",
      body: "Stopped before the Foreman answered.",
      meta: { turn: turn.id },
    });
  });
  return { ok: true, run: turn };
}
