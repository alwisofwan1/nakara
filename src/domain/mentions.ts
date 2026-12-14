// Mentions in a Conversation message (#147): `@factory` asks that factory's
// Foreman; `@agent` names an agent, which answers only inside a Work Item.

export interface Mentions {
  /** Factory slugs, in the order first named, each once. */
  factories: string[];
  /** Agent names, likewise; a name that is also a factory's counts as the factory. */
  agents: string[];
}

/** Code spans and fenced blocks, whose words are no mentions. */
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
/** `@name` at the start or after a space or an opening bracket, not inside an email. */
const MENTION = /(?<![\w.@-])@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)/gi;

export function parseMentions(
  body: string,
  known: { factories: readonly string[]; agents: readonly string[] },
): Mentions {
  const factories = new Set(known.factories.map((f) => f.toLowerCase()));
  const agents = new Set(known.agents.map((a) => a.toLowerCase()));
  const found: Mentions = { factories: [], agents: [] };
  for (const match of body.replace(CODE, " ").matchAll(MENTION)) {
    const name = (match[1] ?? "").toLowerCase();
    const list = factories.has(name)
      ? found.factories
      : agents.has(name)
        ? found.agents
        : undefined;
    if (list && !list.includes(name)) list.push(name);
  }
  return found;
}
