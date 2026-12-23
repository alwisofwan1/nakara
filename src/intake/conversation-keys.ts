// The kv keys that tie a Conversation to Slack and Telegram (#179), for the
// bridges that write them and the delete that removes them (#237).
import type { Store } from "../db.ts";

/** The Conversations bound to a Slack thread, each with the last message it got: JSON `{id: message id}`. */
export const SLACK_CONVERSATIONS = "slack:conversations";
/** The same for the Telegram chat. */
export const TG_CONVERSATIONS = "tg:conversations";
/** The Telegram chat's last Conversation and when it last spoke in it; "" for none. */
export const TG_LAST = "tg:last";

const SLACK_TALK = "slack:talk:";
const TG_LINK = "tg:m:";

/** A Slack thread → its Conversation's id, or DELETED. */
export const slackTalk = (channel: string, ts: string | undefined) =>
  `${SLACK_TALK}${channel}:${ts}`;
/** A Conversation → its Slack thread. */
export const slackConversation = (id: number) => `slack:conversation:${id}`;
/** The Slack message that stands for the answer to come. */
export const slackAnswer = (id: number) => `slack:answer:${id}`;
/** Set once a thread was told that files:read is missing. */
export const slackFilesScope = (channel: string, ts: string) =>
  `slack:files-scope:${channel}:${ts}`;
/** The Work Item made from an answer's offer, by the answer's message id. */
export const slackMade = (messageId: number) => `slack:made:${messageId}`;
/** The Telegram message that stands for the answer to come. */
export const tgAnswer = (id: number) => `tg:answer:${id}`;
export const tgMade = (messageId: number) => `tg:made:${messageId}`;
/** What a Telegram message points at; TG_DELETED once its Conversation is deleted. */
export const tgLink = (messageId: number) => `${TG_LINK}${messageId}`;

/** What a deleted Conversation's Slack thread points at: no id, no content (#237). */
export const DELETED = "deleted";
export const TG_DELETED = JSON.stringify({ deleted: true });
/** Said to a reply in the thread, or to an answer, of a deleted Conversation. */
export const DELETED_NOTICE =
  "This Conversation was deleted in Nakara. Ask again to start a new one.";

export const conversationExists = (store: Store, id: number): boolean =>
  store.repos.conversations.conversation(id) !== undefined;

const readMap = (store: Store, key: string): Record<string, number> =>
  JSON.parse(store.getKv(key) ?? "{}");

/**
 * Set how far the chat got in one Conversation. The map is read again, never
 * written back from before a call to the chat, and a Conversation deleted
 * during that call stays out of it (#237).
 */
export function setDelivered(
  store: Store,
  key: typeof SLACK_CONVERSATIONS | typeof TG_CONVERSATIONS,
  id: number,
  next: (was: number | undefined) => number,
): void {
  if (!conversationExists(store, id)) return;
  const map = readMap(store, key);
  map[id] = next(map[id]);
  store.setKv(key, JSON.stringify(map));
}

/** Whether any of these Conversations is bound to a Slack thread or the Telegram chat. */
export function boundToChat(store: Store, ids: readonly number[]): boolean {
  const slack = readMap(store, SLACK_CONVERSATIONS);
  const telegram = readMap(store, TG_CONVERSATIONS);
  return ids.some(
    (id) =>
      id in slack ||
      id in telegram ||
      store.getKv(slackConversation(id)) !== undefined,
  );
}

/**
 * Remove what the chats keep of a Conversation about to be deleted, in the
 * delete's transaction. Its thread and its Telegram messages keep a marker,
 * so a reply there is told that it was deleted. What belongs to a Work Item
 * (slack:made-item:*) and to Slack's redelivery (slack:seen:*) stays.
 */
export function forgetConversation(
  store: Store,
  id: number,
  messageIds: readonly number[],
): void {
  const { kv } = store.repos;
  for (const talk of kv.kvKeysWithValue(SLACK_TALK, String(id))) {
    // `<channel>:<ts>`, as the thread's other keys end.
    const [channel = "", ts = ""] = talk.slice(SLACK_TALK.length).split(":");
    kv.deleteKv(slackFilesScope(channel, ts));
    kv.setKv(talk, DELETED);
  }
  for (const link of kv.kvKeysWithField(TG_LINK, "conversation", id))
    kv.setKv(link, TG_DELETED);
  kv.deleteKv(slackConversation(id));
  kv.deleteKv(slackAnswer(id));
  kv.deleteKv(tgAnswer(id));
  for (const message of messageIds) {
    kv.deleteKv(slackMade(message));
    kv.deleteKv(tgMade(message));
  }
  for (const key of [SLACK_CONVERSATIONS, TG_CONVERSATIONS]) {
    const map = readMap(store, key);
    if (!(id in map)) continue;
    delete map[id];
    kv.setKv(key, JSON.stringify(map));
  }
  const last = kv.getKv(TG_LAST);
  if (
    last &&
    (JSON.parse(last) as { conversation?: number }).conversation === id
  )
    kv.setKv(TG_LAST, "");
}
