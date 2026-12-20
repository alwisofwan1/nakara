// `c#12` names Conversation 12 (#184). The web keeps its own copy of the
// pattern (web/lib/conversation-refs.ts): client code imports no server module.

/** A `c#<id>` not glued to a word or another `#`. */
export const CONVERSATION_REF = /(?<![\w#])c#(\d+)\b/g;

/** The Conversations a text names, each once, in order. */
export function conversationRefs(text: string): number[] {
  return [
    ...new Set([...text.matchAll(CONVERSATION_REF)].map((m) => Number(m[1]))),
  ];
}
