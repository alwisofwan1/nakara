// `c#12` names Conversation 12 (#184), in any message; as the server reads it.

/** A `c#<id>` not glued to a word or another `#`. */
export const CONVERSATION_REF = /(?<![\w#])c#(\d+)\b/g;

/** Text split into plain parts and references, in order. */
export function splitRefs(
  text: string,
): ({ text: string } | { ref: number; text: string })[] {
  const parts: ({ text: string } | { ref: number; text: string })[] = [];
  let last = 0;
  for (const match of text.matchAll(CONVERSATION_REF)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ ref: Number(match[1]), text: match[0] });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Where `c#<id>` opens. */
export const refPath = (id: number) => `/c/${id}`;

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

/**
 * A remark plugin: `c#12` in Markdown text becomes a link to the
 * Conversation; code keeps it as typed, and so does a link's own text.
 */
export function remarkConversationRefs() {
  const walk = (node: MdNode) => {
    if (!node.children || node.type === "link") return;
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== "text" || !child.value) {
        walk(child);
        return [child];
      }
      return splitRefs(child.value).map((part) =>
        "ref" in part
          ? {
              type: "link",
              url: refPath(part.ref),
              children: [{ type: "text", value: part.text }],
            }
          : { type: "text", value: part.text },
      );
    });
  };
  return (tree: MdNode) => walk(tree);
}
