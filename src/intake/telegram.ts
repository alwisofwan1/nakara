// Telegram bridge over long polling (inbound traffic only reaches this VPS
// through Cloudflare Tunnel, so no webhook). Only one chat is trusted.
// - out: every factory message is sent to the chat with the item's state label
//   and a link to its Work Item page; a pending approval gets
//   Approve / Request changes buttons; with more than one factory it starts
//   with the item's factory name
// - in: a reply to a bot message goes to what it points at: a Work Item
//   (answering its open question or the requested changes) or a
//   Conversation (#179). Other text asks the Foreman, in a new Conversation,
//   of the factory a leading "@handle" names, else the first (ADR 0007:
//   read-only, ask first); for two hours, text without a reply goes on in the
//   chat's last Conversation, and `/new` starts a new one. `work: <request>` makes a Work Item at once when
//   an automation has a telegram/message trigger; `/work` in a Conversation
//   asks the Foreman for a draft, as in the web thread.
import type { Streaming } from "../orchestrator/conversation-live.ts";
import type { Factory } from "../orchestrator/factory.ts";
import { WORK_COMMAND } from "../orchestrator/conversation-runner.ts";
import { answerCommand, CHAT_COMMANDS, parseCommand } from "../web/commands.ts";
import {
  type ChatFile,
  ChatFileError,
  discardFiles,
  keepChatFiles,
  MEDIA_UNSUPPORTED,
  refusedFiles,
  withRefLinks,
  followAnswers,
  makeOfferedWorkItems,
  chatBody,
  offerLabel,
  offerOf,
  stopAnswering,
} from "./chat-answers.ts";
import {
  conversationExists,
  DELETED_NOTICE,
  setDelivered,
  TG_CONVERSATIONS,
  TG_LAST,
  tgAnswer,
  tgLink,
  tgMade,
} from "./conversation-keys.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { itemView, stateLabel } from "../web/items.ts";

export type TelegramApi = (
  method: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

export function telegramApi(token: string): TelegramApi {
  return async (method, body, signal) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ?? null,
    });
    const json = (await res.json()) as {
      ok: boolean;
      result?: unknown;
      description?: string;
    };
    // The URL holds the token; errors carry only Telegram's description.
    if (!json.ok)
      throw new Error(`telegram ${method}: ${json.description ?? res.status}`);
    return json.result;
  };
}

/** Fetches a file by the file_path getFile gave (#182); the URL holds the token. */
export type TelegramDownload = (filePath: string) => Promise<Uint8Array>;

export function telegramDownload(token: string): TelegramDownload {
  return async (filePath) => {
    const res = await fetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
    );
    // The error never holds the URL: it holds the token.
    if (!res.ok) throw new Error(`telegram file download: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
}

/** Said when a file comes with a message to a Work Item: files go to Conversations (#182). */
const FILES_CONVERSATIONS_ONLY =
  "Files go to Conversations only: the text was sent without them.";

/** Telegram's bot API serves files up to this size. */
const TELEGRAM_FILE_LIMIT = 20 * 1024 * 1024;

interface TgMessage {
  message_id: number;
  chat: { id: number };
  from?: { username?: string; first_name?: string };
  text?: string;
  /** A photo's or file's text. */
  caption?: string;
  /** Sizes of one photo, smallest first. */
  photo?: { file_id: string; file_size?: number; width?: number }[];
  document?: { file_id: string; file_name?: string; file_size?: number };
  video?: unknown;
  voice?: unknown;
  audio?: unknown;
  reply_to_message?: { message_id: number };
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; data?: string; message?: TgMessage };
}
/** What a bot message points at, keyed by its message_id. */
type Link =
  | ItemLink
  | { conversation: number }
  /** Its Conversation was deleted (#237). */
  | { deleted: true };
interface ItemLink {
  item: number;
  approval?: number;
  /** The "what should change?" prompt after Request changes. */
  reject?: boolean;
}

const HELP =
  'Ask the Foreman anything: send a message, or start it with @handle for another factory\'s Foreman. Your next messages go on in the same Conversation for two hours; /new starts a new one, and a reply to an older answer goes on in that one. Send /work and it drafts a Work Item for you to make with one tap. Send "work: <request>" to make a Work Item at once. To message a Work Item or answer its question, reply to its notification or send "#<id> <text>". Answered from data, free: /inbox (what needs you), /prs (open pull requests), /status #<id>, /report. Act as in the Inbox: /approve #<id>, /answer #<id> <text>, /changes #<id> <what should change in its spec>, /stop #<id>.';

/** `/new [question]`: a new Conversation (#179). */
const NEW = /^\/new(?:\s+([\s\S]+))?$/i;
/** How long a message without a reply goes on in the last Conversation. */
export const GOES_ON_MS = 2 * 60 * 60 * 1000;

/** `work: <request>`: a Work Item at once, not a Conversation (#179). */
export const WORK = /^work:\s*([\s\S]*)$/i;
const LIMIT = 3500;
export const shorten = (s: string, n: number) =>
  s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, "")}…`; // Telegram allows 4096 characters per message.

/** "@handle request" sends a new request to that handle's factory. */
export const HANDLE = /^@([\w-]+)(?:\s+([\s\S]+))?$/;

/** The registered factories, the default first; see FactoryRegistry. */
export type TelegramFactories = Pick<
  FactoryRegistry,
  "factories" | "default" | "byHandle" | "forItem"
>;

/** What the bridge asks the Foreman through (#179). */
export type TelegramRegistry = TelegramFactories &
  Pick<
    FactoryRegistry,
    | "byFactoryId"
    | "conversations"
    | "conversationHolds"
    | "conversationLive"
    | "store"
    | "config"
  >;

/**
 * The factory a new chat request goes to (a leading "@handle", else the
 * default), the request without the handle and the automation whose
 * `provider`/message trigger takes it; or the reply that says why not.
 */
export function routeRequest(
  factories: TelegramFactories,
  text: string,
  provider: string,
):
  | { factory: Factory; request: string; automation: string }
  | { reply: string } {
  const addressed = HANDLE.exec(text);
  const factory = addressed
    ? // biome-ignore lint/style/noNonNullAssertion: The pattern captures a handle.
      factories.byHandle(addressed[1]!)
    : factories.default;
  if (!factory) return { reply: unknownHandle(factories, addressed?.[1]) };
  const request = addressed ? addressed[2] : text;
  if (!request)
    return {
      reply: `Send the request after the handle: "@${addressed?.[1]} <request>".`,
    };
  const automation = factory.definition?.automations.find(
    (a) =>
      a.frontmatter.enabled &&
      a.frontmatter.triggers.some(
        (t) => t.provider === provider && t.event === "message",
      ),
  );
  if (!automation)
    return {
      reply:
        factories.factories.length > 1
          ? `${factory.record?.name} has no automation with a ${provider}/message trigger.`
          : `Reply to a notification to message its work item. New requests need an automation with a ${provider}/message trigger.`,
    };
  return { factory, request, automation: automation.name };
}

/** Why "@handle" names no factory, with the handles that do. */
export function unknownHandle(
  factories: TelegramFactories,
  handle?: string,
): string {
  const handles = factories.factories
    .map(({ record }) => {
      const slug =
        record?.slug.toLowerCase() === record?.foreman_handle.toLowerCase()
          ? ""
          : ` or @${record?.slug}`;
      return `@${record?.foreman_handle}${slug} (${record?.name})`;
    })
    .join(", ");
  return `Unknown handle @${handle}. Start a request with one of ${handles}, or with no handle for ${factories.default.record?.name}.`;
}

/** A Markdown table: a header row, its |---| line, and the rows after it. */
export const TABLE =
  /^ *\|.*\|? *\n *\|? *:?-{3,}[-:| ]*\n(?: *\|.*(?:\n|$))*/gm;

/** A Markdown table as plain text in columns, its inline marks dropped. */
export function monospaceTable(table: string): string {
  const rows = table
    .trim()
    .split("\n")
    .filter((_, i) => i !== 1)
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim().replace(/\*\*|__|`/g, "")),
    );
  const widths = rows.reduce<number[]>(
    // A row with fewer cells keeps the widths of the columns it lacks.
    (w, row) =>
      Array.from({ length: Math.max(w.length, row.length) }, (_, i) =>
        Math.max(w[i] ?? 0, [...(row[i] ?? "")].length),
      ),
    [],
  );
  const line = (row: string[]) =>
    row
      .map((cell, i) => cell + " ".repeat((widths[i] ?? 0) - [...cell].length))
      .join(" │ ")
      .trimEnd();
  const [head = [], ...body] = rows;
  return [
    line(head),
    widths.map((w) => "─".repeat(w)).join("─┼"),
    ...body.map(line),
  ].join("\n");
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The Foreman's Markdown as the HTML Telegram formats (#179): bold, italic,
 * code, code blocks, links and headings; everything else as text.
 */
export function telegramHtml(markdown: string): string {
  const kept: string[] = [];
  const keep = (html: string) => `\uE000${kept.push(html) - 1}\uE000`;
  const text = markdown
    // Tables first: Telegram has none, so a monospace block keeps the columns.
    .replace(
      TABLE,
      (table: string) =>
        // The line break after the table stays, so the text after it does too.
        keep(`<pre>${escapeHtml(monospaceTable(table))}</pre>`) +
        (table.endsWith("\n") ? "\n" : ""),
    )
    // Code next, so nothing inside it is formatted.
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) =>
      keep(`<pre>${escapeHtml(code)}</pre>`),
    )
    .replace(/`([^`\n]+)`/g, (_, code: string) =>
      keep(`<code>${escapeHtml(code)}</code>`),
    )
    .replace(
      /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_, label: string, url: string) =>
        keep(
          `<a href="${escapeHtml(url).replace(/"/g, "&quot;")}">${escapeHtml(label)}</a>`,
        ),
    );
  return escapeHtml(text)
    .replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/__([^_\n]+)__/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<i>$2</i>")
    .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1<i>$2</i>")
    .replace(/\uE000(\d+)\uE000/g, (_, i: string) => kept[Number(i)] ?? "");
}

/** A streaming answer: its text so far, then what the Foreman is doing now. */
function streamingText({ text, tools }: Streaming): string {
  const doing = tools.at(-1)?.replace(/^mcp__nakara__/, "");
  return [
    text ? shorten(text, LIMIT) : "Thinking…",
    doing ? `⋯ ${doing}` : "⋯",
  ].join("\n\n");
}

/** Make it a Work Item, on an answer that offers one (#179). */
function offerButton(messageId: number, meta: string | null) {
  const offer = offerOf(meta);
  if (!offer) return undefined;
  return {
    inline_keyboard: [
      [{ text: offerLabel(offer), callback_data: `w:${messageId}` }],
    ],
  };
}

/** Stop, while the Foreman answers in Conversation `id` (#179). */
const stopButton = (id: number) => ({
  inline_keyboard: [[{ text: "Stop", callback_data: `s:${id}` }]],
});

export class TelegramBridge {
  private abort = new AbortController();
  private busy = false;
  private timer: NodeJS.Timeout | undefined;
  readonly factories: TelegramRegistry;
  /** Replaceable in tests, as Telegram answers. */
  api: TelegramApi;
  readonly chatId: string;
  /** Replaceable in tests, as Telegram serves a file. */
  download: TelegramDownload;
  constructor(
    factories: TelegramRegistry,
    api: TelegramApi,
    chatId: string,
    download: TelegramDownload = async () => {
      throw new Error("no file download");
    },
  ) {
    this.factories = factories;
    this.api = api;
    this.chatId = chatId;
    this.download = download;
  }

  /**
   * Download a message's photo (its largest size) or document and keep it
   * for the message (#182); what could not be read is said.
   */
  private async keepFiles(
    m: TgMessage,
  ): Promise<{ id: number; name: string }[]> {
    const largest = m.photo?.at(-1);
    const file = largest
      ? {
          id: largest.file_id,
          name: `photo-${m.message_id}.jpg`,
          size: largest.file_size,
        }
      : m.document
        ? {
            id: m.document.file_id,
            name: m.document.file_name ?? `file-${m.message_id}`,
            size: m.document.file_size,
          }
        : undefined;
    if (!file) return [];
    const chatFile: ChatFile = {
      name: file.name,
      size: file.size,
      fetch: async () => {
        if ((file.size ?? 0) > TELEGRAM_FILE_LIMIT)
          throw new ChatFileError(
            "it is larger than Telegram lets bots download.",
          );
        const got = (await this.api("getFile", { file_id: file.id })) as {
          file_path?: string;
        };
        if (!got.file_path) throw new Error("telegram getFile: no file_path");
        return this.download(got.file_path);
      },
    };
    const kept = await keepChatFiles(this.factories, "telegram", [chatFile]);
    const refused = refusedFiles(kept.refusals);
    if (refused) await this.say(refused);
    return kept.files;
  }

  /**
   * The default factory. The store is shared, and it passes actions on an
   * item to the item's own factory.
   */
  get factory(): Factory {
    return this.factories.default;
  }

  start(): void {
    this.streamAnswers();
    // The command menu Telegram shows on "/" (#181).
    void this.api("setMyCommands", {
      commands: [
        ...CHAT_COMMANDS.map((c) => ({
          command: c.name,
          description: `${c.about}${c.args ? ` (/${c.name} ${c.args})` : ""}`,
        })),
        { command: "new", description: "Start a new Conversation" },
      ],
    }).catch((e: unknown) => this.failed("telegram.send_failed", e));
    const store = this.factory.store;
    // Start from now: no backlog of old messages on first run.
    if (!store.getKv("tg:cursor"))
      store.setKv("tg:cursor", String(store.lastMessageId()));
    if (this.chatId) this.timer = setInterval(() => void this.flush(), 5_000);
    void this.listen();
  }

  stop(): void {
    this.unfollow();
    clearInterval(this.timer);
    this.abort.abort();
  }

  /** Send factory messages written since the last flush. */
  async flush(): Promise<void> {
    // Asked while a flush runs: one more after it, so nothing waits 5 s.
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    const store = this.factory.store;
    try {
      for (const m of store.factoryMessagesAfter(
        Number(store.getKv("tg:cursor") ?? 0),
      )) {
        // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
        const item = store.item(m.item_id)!;
        const approval = store
          .approvals(item.id)
          .find(
            (a) =>
              a.status === "pending" && !store.getKv(`tg:approval:${a.id}`),
          );
        const buttons =
          approval?.kind === "spec"
            ? {
                inline_keyboard: [
                  [
                    { text: "Approve", callback_data: `a:${approval.id}:y` },
                    {
                      text: "Request changes",
                      callback_data: `a:${approval.id}:n`,
                    },
                  ],
                ],
              }
            : undefined;
        const question = approval?.kind === "question";
        const hint = question
          ? `\n\n(Reply to this message, or send "#${item.id} <answer>".)`
          : "";
        const state = stateLabel(
          item,
          itemView(item, store.runs(item.id), store.approvals(item.id)),
        );
        const publicUrl = this.factory.config.publicUrl;
        const page = publicUrl ? `\n${publicUrl}/items/${item.id}` : "";
        const owner =
          this.factories.factories.length > 1
            ? this.factories.forItem(item.id)?.record?.name
            : undefined;
        const prefix = owner ? `[${owner}] ` : "";
        const text = `${prefix}#${item.id} ${item.title}\n${state}${page}\n\n${m.body.slice(0, LIMIT)}${hint}`;
        const sent = (await this.api("sendMessage", {
          chat_id: this.chatId,
          text,
          reply_markup:
            buttons ?? (question ? { force_reply: true } : undefined),
        })) as TgMessage;
        this.link(sent.message_id, { item: item.id, approval: approval?.id });
        if (approval)
          store.setKv(`tg:approval:${approval.id}`, String(sent.message_id));
        store.setKv("tg:cursor", String(m.id));
      }
      await this.flushConversations();
    } catch (e) {
      this.failed("telegram.send_failed", e);
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        void this.flush();
      }
    }
  }

  private again = false;

  private async listen(): Promise<void> {
    const store = this.factory.store;
    while (!this.abort.signal.aborted) {
      try {
        const offset = Number(store.getKv("tg:offset") ?? 0);
        const updates = (await this.api(
          "getUpdates",
          {
            offset,
            timeout: 50,
            allowed_updates: ["message", "callback_query"],
          },
          this.abort.signal,
        )) as TgUpdate[];
        this.factory.telemetry.metrics.lastPoll.set(
          { source: "telegram" },
          Date.now() / 1000,
        );
        for (const u of updates) {
          store.setKv("tg:offset", String(u.update_id + 1));
          await this.handle(u).catch((e: unknown) =>
            this.say(`Error: ${String(e).slice(0, 500)}`),
          );
        }
      } catch (e) {
        if (this.abort.signal.aborted) return;
        this.failed("intake.poll_failed", e);
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  }

  async handle(u: TgUpdate): Promise<void> {
    const chat = u.message?.chat.id ?? u.callback_query?.message?.chat.id;
    if (!this.chatId)
      return void this.factory.telemetry.log.info("telegram.untrusted_chat", {
        chat,
        message: `message from chat ${chat}; set NAKARA_TELEGRAM_CHAT_ID to trust it`,
      });
    if (String(chat) !== this.chatId) return;

    if (u.callback_query) {
      const data = u.callback_query.data ?? "";
      const [, id, yes] = /^a:(\d+):([yn])$/.exec(data) ?? [];
      const stop = /^s:(\d+)$/.exec(data)?.[1];
      // Stop says what it did as a toast: the chat keeps only the answer.
      await this.api("answerCallbackQuery", {
        callback_query_id: u.callback_query.id,
        ...(stop && { text: this.stopAnswer(Number(stop)) }),
      });
      if (stop) return;
      const tapped = u.callback_query.message?.message_id;
      const make = /^w:(\d+)$/.exec(data)?.[1];
      if (make) return this.makeWorkItem(Number(make), tapped);
      if (!id) return;
      const approval = this.factory.store.approval(Number(id));
      if (approval?.status !== "pending")
        return this.say("This request is no longer pending.");
      // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
      const msg = u.callback_query.message!;
      await this.api("editMessageReplyMarkup", {
        chat_id: this.chatId,
        message_id: msg.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      if (yes === "y") {
        this.factory.answerApproval(approval.id, {
          approved: true,
          answer: "",
        });
        return this.say(`#${approval.item_id}: spec approved.`);
      }
      const ask = (await this.api("sendMessage", {
        chat_id: this.chatId,
        text: `#${approval.item_id}: what should change? Reply to this message.`,
        reply_markup: { force_reply: true },
      })) as TgMessage;
      return this.link(ask.message_id, {
        item: approval.item_id,
        approval: approval.id,
        reject: true,
      });
    }

    const m = u.message;
    const typed = (m?.text ?? m?.caption)?.trim() ?? "";
    // Voice notes, video and audio stay out (#182); their caption goes on.
    if (m && (m.video || m.voice || m.audio)) await this.say(MEDIA_UNSUPPORTED);
    if (!m) return;
    // A photo or document goes with its caption to a Conversation (#182).
    const attaches = Boolean(m.photo || m.document);
    if (!typed && !attaches) return;
    const text = typed;
    // A command answers from data, wherever it is sent (#181): no Run.
    const command = parseCommand(typed);
    if (command)
      return void (await this.rich(
        "sendMessage",
        shorten(answerCommand(this.factories, command), 3500),
        {},
      ));
    // "#12 text" addresses an item without replying.
    const tagged = /^#(\d+)\s+([\s\S]+)$/.exec(text);
    const replied =
      m.reply_to_message && this.links(m.reply_to_message.message_id);
    if (m.reply_to_message && !replied)
      this.factory.telemetry.log.info("telegram.unknown_reply", {
        message_id: m.reply_to_message.message_id,
      });
    if (replied && "deleted" in replied) return this.say(DELETED_NOTICE);
    // A reply to the Foreman's answer goes on in its Conversation (#179).
    if (replied && "conversation" in replied)
      return this.ask(replied.conversation, text, m);
    const pending =
      tagged &&
      this.factory.store
        .approvals(Number(tagged[1]))
        .find((a) => a.status === "pending" && a.kind === "question");
    const link: ItemLink | undefined =
      replied ||
      (tagged ? { item: Number(tagged[1]), approval: pending?.id } : undefined);
    // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
    const body = replied || !tagged ? text : tagged[2]!;
    if (link) {
      if (attaches) await this.say(FILES_CONVERSATIONS_ONLY);
      if (!body) return;
      const approval = link.approval
        ? this.factory.store.approval(link.approval)
        : undefined;
      if (
        approval?.status === "pending" &&
        (link.reject || approval.kind === "question")
      )
        this.factory.answerApproval(approval.id, {
          approved: false,
          answer: body,
        });
      else this.factory.sendMessage(link.item, body, { via: "chat" });
      return this.say(`Sent to #${link.item}.`);
    }

    const work = WORK.exec(text);
    if (work) {
      if (attaches) await this.say(FILES_CONVERSATIONS_ONLY);
      return this.workItem(m, work[1]?.trim() ?? "");
    }
    // /new [question]: the chat's next question starts a new Conversation.
    const fresh = NEW.exec(text);
    if (fresh) {
      this.factory.store.setKv(TG_LAST, "");
      return fresh[1]
        ? this.startConversation(fresh[1].trim(), m)
        : this.say("The next message starts a new Conversation.");
    }
    // Without a reply, the chat goes on in its last Conversation, a while (#179).
    const last = HANDLE.test(text) ? undefined : this.lastConversation();
    if (
      last !== undefined &&
      (!text.startsWith("/") || WORK_COMMAND.test(text))
    )
      return this.ask(last, text, m);
    // Commands like /start (sent when the bot is first opened) are not questions.
    if (text.startsWith("/")) return this.say(HELP);
    return this.startConversation(text, m);
  }

  /** `work: <request>`: a Work Item at once, as a chat request was before #179. */
  private async workItem(m: TgMessage, text: string): Promise<void> {
    const routed = routeRequest(this.factories, text, "telegram");
    if ("reply" in routed) return this.say(routed.reply);
    const { factory, request, automation } = routed;
    const item = factory.createWorkItem({
      // biome-ignore lint/style/noNonNullAssertion: Preserve the existing required-record assumption instead of silently skipping missing data.
      title: shorten(request.split("\n")[0]!, 80),
      request,
      requester: m.from?.username ?? m.from?.first_name ?? null,
      source: "telegram",
      sourceRef: `telegram:${m.chat.id}:${m.message_id}`,
      repo: null,
      automation,
    });
    const ack = (await this.api("sendMessage", {
      chat_id: this.chatId,
      text: `Created #${item.id}${this.factories.factories.length > 1 ? ` in ${factory.record?.name}` : ""}. Reply here to add to it.`,
    })) as TgMessage;
    this.link(ack.message_id, { item: item.id });
  }

  /** Ask the Foreman of the factory a leading @handle names, else the first, in a new Conversation (#179). */
  private async startConversation(
    text: string,
    /** The message, for its photo or document (#182). */
    m?: TgMessage,
  ): Promise<void> {
    const addressed = HANDLE.exec(text);
    const factory = addressed
      ? // biome-ignore lint/style/noNonNullAssertion: The pattern captures a handle.
        this.factories.byHandle(addressed[1]!)
      : this.factories.default;
    if (!factory?.record)
      return this.say(unknownHandle(this.factories, addressed?.[1]));
    const files = m ? await this.keepFiles(m) : [];
    const question = (addressed ? addressed[2] : text) ?? "";
    if (!question && !files.length)
      return addressed
        ? this.say(`Ask after the handle: "@${addressed[1]} <question>".`)
        : undefined;
    const started = this.factories.conversations.start(
      factory.record.id,
      question,
      undefined,
      files,
    );
    await this.answering(
      started.conversation.id,
      factory.record.name,
      started.message.id,
    );
  }

  /** The Operator's message in a Conversation the chat is bound to (#179). */
  private async ask(
    conversationId: number,
    text: string,
    /** The message, for its photo or document (#182). */
    m?: TgMessage,
  ): Promise<void> {
    const conversation =
      this.factory.store.repos.conversations.conversation(conversationId);
    if (!conversation) return this.say("That Conversation is gone.");
    const files = m ? await this.keepFiles(m) : [];
    if (!text && !files.length) return;
    const asked = this.factories.conversations.reply(
      conversationId,
      text,
      undefined,
      files.map((f) => f.id),
    );
    // Deleted while its files were downloaded (#237): they go too.
    if (!asked) {
      await discardFiles(this.factories, files).catch((e: unknown) =>
        this.failed("telegram.file_discard_failed", e),
      );
      return this.say(DELETED_NOTICE);
    }
    const name =
      conversation.factory_id === null
        ? "Home"
        : this.factories.byFactoryId(conversation.factory_id)?.record?.name;
    await this.answering(
      conversationId,
      name ?? "the factory",
      asked.message.id,
    );
  }

  /**
   * The message that stands for the Foreman's answer until it comes: it is
   * edited as the answer streams, and replaced by it (#179).
   */
  private async answering(
    conversationId: number,
    name: string,
    asked: number,
  ): Promise<void> {
    const sent = (await this.api("sendMessage", {
      chat_id: this.chatId,
      text: `Asking the Foreman of ${name}…`,
      reply_markup: stopButton(conversationId),
    })) as TgMessage;
    this.linkConversation(sent.message_id, conversationId);
    const store = this.factory.store;
    // Deleted during the call (#237): nothing of it is written back.
    if (!conversationExists(store, conversationId)) return;
    store.setKv(tgAnswer(conversationId), String(sent.message_id));
    store.setKv(
      TG_LAST,
      JSON.stringify({ conversation: conversationId, at: Date.now() }),
    );
    // Bound: what is said in it after the Operator's message comes here.
    setDelivered(store, TG_CONVERSATIONS, conversationId, (was = 0) =>
      Math.max(was, asked),
    );
  }

  /** Stop on an answer: stop the turns answering in the Conversation, as the web's Stop does (#179). */
  private stopAnswer(conversationId: number): string {
    return stopAnswering(this.factories, conversationId)
      ? "Stopped."
      : "The Foreman already answered. No Foreman is answering now.";
  }

  /**
   * Make it a Work Item, tapped on an answer that offers one (#179): the
   * offer as the Foreman drafted it, through the same path as the web
   * thread's Create. Once per answer.
   */
  private async makeWorkItem(
    messageId: number,
    tapped: number | undefined,
  ): Promise<void> {
    const store = this.factory.store;
    if (store.getKv(tgMade(messageId)))
      return this.say("That Work Item is already made.");
    const made = await makeOfferedWorkItems(this.factories, messageId);
    if (!made.ok) return this.say(made.error.message);
    if (store.repos.conversations.messagesById([messageId]).size)
      store.setKv(tgMade(messageId), String(made.item.id));
    if (tapped !== undefined)
      await this.api("editMessageReplyMarkup", {
        chat_id: this.chatId,
        message_id: tapped,
        reply_markup: { inline_keyboard: [] },
      });
  }

  /** The chat's last Conversation, while it spoke there less than GOES_ON_MS ago. */
  private lastConversation(): number | undefined {
    const raw = this.factory.store.getKv(TG_LAST);
    if (!raw) return undefined;
    const last = JSON.parse(raw) as { conversation: number; at: number };
    return Date.now() - last.at < GOES_ON_MS &&
      this.factory.store.repos.conversations.conversation(last.conversation)
      ? last.conversation
      : undefined;
  }

  /**
   * Send or edit `markdown` as Telegram HTML; text Telegram cannot parse goes
   * again as it was written (#179).
   */
  private async rich(
    method: "sendMessage" | "editMessageText",
    markdown: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    try {
      return await this.api(method, {
        chat_id: this.chatId,
        ...body,
        text: telegramHtml(markdown),
        parse_mode: "HTML",
      });
    } catch (error) {
      if (!/parse entities/i.test(String(error))) throw error;
      return this.api(method, {
        chat_id: this.chatId,
        ...body,
        text: markdown,
      });
    }
  }

  /** The Conversations the chat is bound to, each with the last message it got (#179). */
  private bound(): Record<number, number> {
    return JSON.parse(this.factory.store.getKv(TG_CONVERSATIONS) ?? "{}");
  }

  /**
   * Stream each answer of a bound Conversation into the message that stands
   * for it (#179): its text so far and what it is doing, an edit at most
   * every EDIT_MS (Telegram limits edits), with Stop.
   */
  streamAnswers(): void {
    this.unfollow = followAnswers(this.factories.conversationLive, {
      edit: (streaming) => {
        const message = this.factory.store.getKv(
          tgAnswer(streaming.conversationId),
        );
        if (!message) return false;
        return this.rich("editMessageText", streamingText(streaming), {
          message_id: Number(message),
          reply_markup: stopButton(streaming.conversationId),
        }).catch((e: unknown) => this.failed("telegram.send_failed", e));
      },
      ended: () => void this.flush(),
    });
  }

  private unfollow: () => void = () => {};

  /**
   * What the Foreman (or Nakara) said in a bound Conversation since the chat
   * last got it: the answer replaces the message that stood for it, with
   * Make it a Work Item when it offers one; anything later is a new message.
   */
  private async flushConversations(): Promise<void> {
    const store = this.factory.store;
    for (const [key, after] of Object.entries(this.bound())) {
      const id = Number(key);
      for (const m of store.repos.conversations.messages(id, after)) {
        if (m.author !== "operator") {
          const offer = offerButton(m.id, m.meta);
          // A note that the turn waits (held) is said beside the answer to come.
          const held = Boolean(
            (JSON.parse(m.meta ?? "{}") as { held?: unknown }).held,
          );
          const standing = held ? "" : store.getKv(tgAnswer(id));
          const text = withRefLinks(
            shorten(
              chatBody(m, this.factory.config.publicUrl ?? undefined),
              LIMIT,
            ),
            this.factory.config.publicUrl,
          );
          let delivered: number;
          if (standing) {
            await this.rich("editMessageText", text, {
              message_id: Number(standing),
              reply_markup: offer ?? { inline_keyboard: [] },
            });
            if (conversationExists(store, id)) store.setKv(tgAnswer(id), "");
            delivered = Number(standing);
          } else {
            const sent = (await this.rich("sendMessage", text, {
              ...(offer && { reply_markup: offer }),
            })) as TgMessage;
            delivered = sent.message_id;
          }
          this.linkConversation(delivered, id);
          // Deleted during the call (#237): the rest of it is not sent.
          if (!conversationExists(store, id)) break;
          // Delivered into the chat, it counts as read (#183, Q9).
          store.repos.conversations.markRead(id, m.id);
        }
        setDelivered(store, TG_CONVERSATIONS, id, () => m.id);
      }
    }
  }

  /** Count and log a failed poll or delivery; the error never holds the token (see telegramApi). */
  private failed(event: string, error: unknown): void {
    const { log, metrics } = this.factory.telemetry;
    metrics.pollErrors.inc({ source: "telegram" });
    log.error(event, { source: "telegram", error });
  }

  private async say(text: string): Promise<void> {
    await this.api("sendMessage", { chat_id: this.chatId, text });
  }

  private link(messageId: number, link: Link): void {
    this.factory.store.setKv(tgLink(messageId), JSON.stringify(link));
  }

  /** Point a message at its Conversation, or at none when it was deleted meanwhile (#237). */
  private linkConversation(messageId: number, id: number): void {
    this.link(
      messageId,
      conversationExists(this.factory.store, id)
        ? { conversation: id }
        : { deleted: true },
    );
  }

  private links(messageId: number): Link | undefined {
    const v = this.factory.store.getKv(tgLink(messageId));
    return v ? (JSON.parse(v) as Link) : undefined;
  }
}
