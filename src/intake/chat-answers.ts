// What every chat bridge (Telegram, Slack) does with a Conversation (#179):
// follow the Foreman's answer as it streams, and make the Work Items an
// answer offers through the web thread's own path. Each bridge only says how
// its chat shows a message.
import type { Streaming } from "../orchestrator/conversation-live.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { Throttle } from "../orchestrator/throttle.ts";
import type { WorkItemOffer } from "../mcp/types.ts";
import {
  type MadeWorkItems,
  makeConversationWorkItems,
} from "../web/conversation-work.ts";

/** Said when a chat message carries images or files: the Foreman reads text only (#179). */
export const FILES_UNREAD =
  "I can't read images or files yet: only the text goes to the Foreman.";

/**
 * The question as the Foreman gets it: with a line that says files came that
 * it cannot see, so it asks for a description instead of a resend (#179).
 */
export function withUnreadFiles(text: string, files: number): string {
  if (!files) return text;
  return `${text}\n\n(The Operator attached ${files === 1 ? "an image or file" : `${files} images or files`} here, which Nakara cannot show you: ask them to describe it if the answer needs it.)`;
}

/** Chats limit how often one message is edited: an answer streams at most this often. */
export const EDIT_MS = 1500;

/**
 * Follow the Foreman's answers as they stream: `edit` with the latest of an
 * answer at most every EDIT_MS, the pending one at its end, then `ended`
 * (the stored answer is in by then). Returns the unfollow.
 */
export function followAnswers(
  live: FactoryRegistry["conversationLive"],
  on: {
    /** Show what is written so far; false when the chat holds no message for it. */
    edit(streaming: Streaming): boolean | Promise<unknown>;
    ended(conversationId: number): void;
  },
): () => void {
  const edits = new Map<number, { throttle: Throttle; latest: Streaming }>();
  const onDelta = (streaming: Streaming) => {
    let edit = edits.get(streaming.conversationId);
    if (!edit) {
      const created = {
        latest: streaming,
        throttle: new Throttle(() => void on.edit(created.latest), EDIT_MS),
      };
      edit = created;
      edits.set(streaming.conversationId, created);
    }
    edit.latest = streaming;
    edit.throttle.call();
  };
  const onEnd = ({ conversationId }: { conversationId: number }) => {
    // What is pending goes out; the answer, stored in the same tick, right after.
    edits.get(conversationId)?.throttle.flush();
    edits.delete(conversationId);
    setImmediate(() => on.ended(conversationId));
  };
  live.on("delta", onDelta);
  live.on("end", onEnd);
  return () => {
    live.off("delta", onDelta);
    live.off("end", onEnd);
  };
}

/** The offer an answer carries, if it carries one. */
export function offerOf(meta: string | null): WorkItemOffer | undefined {
  return (JSON.parse(meta ?? "{}") as { offer?: WorkItemOffer }).offer;
}

/** What Make it a Work Item says on its button. */
export function offerLabel(offer: WorkItemOffer): string {
  const linked = offer.waiting?.length ?? 0;
  return linked
    ? `Make them Work Items (${linked + 1}, linked)`
    : "Make it a Work Item";
}

/**
 * Make it a Work Item, pressed on the answer `messageId`: the Work Items its
 * offer drafts, as the Foreman drafted them, through the web thread's path.
 */
export async function makeOfferedWorkItems(
  registry: Pick<
    FactoryRegistry,
    "store" | "conversations" | "byFactoryId" | "config"
  >,
  messageId: number,
): Promise<MadeWorkItems> {
  const store = registry.store;
  const message = store.repos.conversations
    .messagesById([messageId])
    .get(messageId);
  const offer = offerOf(message?.meta ?? null);
  if (!message || !offer)
    return {
      ok: false,
      status: 404,
      error: { code: "not_found", message: "That answer offers no Work Item." },
    };
  const conversation = store.repos.conversations.conversation(
    message.conversation_id,
  );
  // At Home, made in the answering Foreman's factory; a linked offer names each one's.
  const answeredIn =
    conversation?.factory_id === null && message.factory_id !== null
      ? store.repos.factories
          .factories()
          .find((f) => f.id === message.factory_id)?.slug
      : undefined;
  const draft = (e: Omit<WorkItemOffer, "waiting">) => ({
    title: e.title,
    request: e.summary,
    repo: e.repository,
    spec: e.spec ?? false,
    ...(e.factory && { factory: e.factory }),
  });
  return makeConversationWorkItems(registry, message.conversation_id, {
    ...draft(offer),
    ...(offer.waiting?.length && offer.factory
      ? { factory: offer.factory }
      : answeredIn
        ? { factory: answeredIn }
        : {}),
    linked: (offer.waiting ?? []).map(draft),
  });
}

/** Stop the turns answering in a Conversation, as the web's Stop does; how many stopped. */
export function stopAnswering(
  registry: Pick<FactoryRegistry, "store" | "byFactoryId">,
  conversationId: number,
): number {
  return registry.store.repos.runs
    .conversationTurns(conversationId)
    .filter((t) => t.status === "queued" || t.status === "running")
    .filter((t) => registry.byFactoryId(t.factory_id)?.stopRun(t.id).ok).length;
}
