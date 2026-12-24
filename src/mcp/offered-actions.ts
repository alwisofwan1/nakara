// The actions a Foreman may offer in a Conversation, beside a Work Item: it
// names what it would do, the Operator presses the button, and only then does
// Nakara act, through the path the web UI takes (ADR 0007, "Offered actions").
import { z } from "zod";

/** The most actions one answer offers. */
export const ACTIONS_MAX = 6;
/** The most Conversations one action names. */
export const ACTION_CONVERSATIONS_MAX = 200;

const id = z.number().int().positive();
const reason = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .describe(
    "Why, in one line, in the Operator's language: what makes this the right move.",
  );
const conversations = z
  .array(id)
  .min(1)
  .max(ACTION_CONVERSATIONS_MAX)
  .describe("Conversation ids (12 for c#12).");
const workItem = id.describe("The Work Item's id.");

export const OfferedAction = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("archive_conversations"),
    conversations,
    reason,
  }),
  z.strictObject({
    kind: z.literal("delete_conversations"),
    conversations,
    reason,
  }),
  z.strictObject({
    kind: z.literal("message_work_item"),
    workItem,
    message: z
      .string()
      .trim()
      .min(1)
      .max(5000)
      .describe("Sent to the Work Item's thread as the Operator's message."),
    reason,
  }),
  z.strictObject({ kind: z.literal("retry"), workItem, reason }),
  z.strictObject({ kind: z.literal("raise_budget"), workItem, reason }),
  z.strictObject({ kind: z.literal("stop"), workItem, reason }),
  z.strictObject({ kind: z.literal("cancel"), workItem, reason }),
]);
export type OfferedAction = z.infer<typeof OfferedAction>;

export const OfferedActions = z.array(OfferedAction).min(1).max(ACTIONS_MAX);

/** A Conversation an action names, as it was when the action was offered. */
export interface ActionConversation {
  id: number;
  title: string;
  /** With `archivedAt`: a delete is refused once either changed (#237). */
  lastMessageId: number;
  archivedAt: string | null;
}

/**
 * An offered action as its answer keeps it (`meta.actions`): what it names is
 * read from the database, not from the Foreman, so the card shows the truth.
 */
export type StoredAction = { reason: string } & (
  | {
      kind: "archive_conversations" | "delete_conversations";
      conversations: ActionConversation[];
    }
  | {
      kind: "message_work_item";
      item: { id: number; title: string };
      message: string;
    }
  | {
      kind: "retry" | "raise_budget" | "stop" | "cancel";
      item: { id: number; title: string };
    }
);
