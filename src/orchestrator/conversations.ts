// What the Operator does in a Conversation (ADR 0007): start one, and post a
// message. Each message asks the Foreman of every factory taking part for a
// Conversation Turn, which the Scheduler starts ahead of item work.
import type {
  Conversation,
  ConversationMessage,
  ConversationTurn,
  Store,
} from "../db.ts";

/** What the service needs to know about a factory's Foreman and whether it may start now. */
export interface ConversationHooks {
  /** The factory's Foreman as its definition names it; undefined without a valid definition. */
  foreman(
    factoryId: number,
  ): { agent: string; harness: string; model: string | null } | undefined;
  /** Why the factory holds new turns now (paused, Daily Budget, no definition), or null. */
  hold(factoryId: number): string | null;
  /** Start what can start. */
  pump(): void;
}

export interface Asked {
  message: ConversationMessage;
  /** The turns this message queued; none for a factory that already had one waiting. */
  turns: ConversationTurn[];
}

export class ConversationService {
  private readonly store: Store;
  private readonly hooks: ConversationHooks;

  constructor(store: Store, hooks: ConversationHooks) {
    this.store = store;
    this.hooks = hooks;
  }

  /**
   * Start a Conversation in a factory (null: Home) with the Operator's first
   * message, asked of `answering` (the factories its mentions name) or else
   * of those answering() gives.
   */
  start(
    factoryId: number | null,
    body: string,
    answering?: readonly number[],
    /** Pending files to attach to the first message (#182). */
    files: readonly { id: number; name: string }[] = [],
    /** The message's meta: the MCP token it came through (#242). */
    meta?: unknown,
  ): Asked & { conversation: Conversation } {
    const started = this.store.transaction(() => {
      // A message of files only is titled by its first file (#182).
      const { conversation, message } = this.store.repos.conversations.start(
        factoryId,
        body,
        body.trim() || !files[0] ? undefined : files[0].name,
        "message",
        meta,
      );
      this.store.repos.conversationFiles.attach(
        files.map((f) => f.id),
        conversation.id,
        message.id,
      );
      return {
        conversation,
        message,
        turns: this.ask(conversation, message, answering),
      };
    });
    this.hooks.pump();
    return started;
  }

  /**
   * A Conversation an Automation starts (#151): Nakara posts what fired, and
   * the factory's Foreman is asked to post first, read-only.
   */
  fired(factoryId: number, title: string, body: string): Conversation {
    const conversation = this.store.transaction(() => {
      const { conversation, message } = this.store.repos.conversations.post(
        factoryId,
        title,
        { body, meta: { automation: true } },
      );
      this.ask(conversation, message, [factoryId]);
      return conversation;
    });
    this.hooks.pump();
    return conversation;
  }

  /** Post the Operator's message, asked as start() asks; undefined when there is no such Conversation. */
  reply(
    conversationId: number,
    body: string,
    answering?: readonly number[],
    /** Pending files to attach to the message (#182). */
    files: readonly number[] = [],
    /** The message's meta: the MCP token it came through (#242). */
    meta?: unknown,
  ): Asked | undefined {
    const conversation =
      this.store.repos.conversations.conversation(conversationId);
    if (!conversation) return undefined;
    const text = body.trim();
    if (!text && !files.length) throw new Error("A message needs text.");
    const asked = this.store.transaction(() => {
      const message = this.store.repos.conversations.addMessage(
        conversationId,
        { author: "operator", body: text, meta },
      );
      this.store.repos.conversationFiles.attach(
        files,
        conversationId,
        message.id,
      );
      return { message, turns: this.ask(conversation, message, answering) };
    });
    this.hooks.pump();
    return asked;
  }

  /**
   * The factories that answer a message naming none: a factory's
   * Conversation, its own; Home, every factory taking part so far, in the
   * order they joined (none before a message names one, #147).
   */
  answering(conversation: Conversation): number[] {
    if (conversation.factory_id !== null) return [conversation.factory_id];
    const taking = [
      ...new Set(
        this.store.repos.runs
          .conversationTurns(conversation.id)
          .map((t) => t.factory_id),
      ),
    ];
    return taking;
  }

  /**
   * Queue a turn for each answering factory. A factory with a turn already
   * waiting gets none: that turn reads every message when it starts, so the
   * Operator gets one answer, not one per message. A held factory's turn
   * waits, and the Conversation says why and until when.
   */
  private ask(
    conversation: Conversation,
    message: ConversationMessage,
    answering: readonly number[] = this.answering(conversation),
  ): ConversationTurn[] {
    const runs = this.store.repos.runs;
    const waiting = new Set(
      runs
        .conversationTurns(conversation.id)
        .filter((t) => t.status === "queued")
        .map((t) => t.factory_id),
    );
    const turns: ConversationTurn[] = [];
    for (const factoryId of answering) {
      if (waiting.has(factoryId)) continue;
      const foreman = this.hooks.foreman(factoryId);
      turns.push(
        runs.createConversationTurn({
          conversation_id: conversation.id,
          factory_id: factoryId,
          agent: foreman?.agent ?? "foreman",
          harness: foreman?.harness ?? "claude",
          model: foreman?.model ?? null,
          input: message.body,
          // Resolved when the turn starts, after any turn before it ended.
          session_id: null,
        }),
      );
      const held = this.hooks.hold(factoryId);
      if (held)
        this.store.repos.conversations.addMessage(conversation.id, {
          author: "nakara",
          body: `${held}. The Foreman answers once it can start.`,
          meta: { held: factoryId },
        });
    }
    return turns;
  }
}
