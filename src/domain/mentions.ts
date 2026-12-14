// Mentions in a message (#147, #150): in a Conversation `@factory` asks that
// factory's Foreman; in a Work Item thread `@agent` reaches that agent
// through the Foreman. A name that is neither is told so.

export interface Mentions {
  /** Factory slugs, in the order first named, each once. */
  factories: string[];
  /** Agent names, likewise; a name that is also a factory's counts as the factory. */
  agents: string[];
  /** Names that are neither, likewise. */
  unknown: string[];
}

/** Code spans and fenced blocks, whose words are no mentions. */
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
/** `@name` at the start or after a space or an opening bracket, not inside an email, nor a Slack user tag `<@U0123>`. */
const MENTION = /(?<![\w.@<-])@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)/gi;

export function parseMentions(
  body: string,
  known: { factories: readonly string[]; agents: readonly string[] },
): Mentions {
  const factories = new Set(known.factories.map((f) => f.toLowerCase()));
  const agents = new Set(known.agents.map((a) => a.toLowerCase()));
  const found: Mentions = { factories: [], agents: [], unknown: [] };
  for (const match of body.replace(CODE, " ").matchAll(MENTION)) {
    const name = (match[1] ?? "").toLowerCase();
    const list = factories.has(name)
      ? found.factories
      : agents.has(name)
        ? found.agents
        : found.unknown;
    if (!list.includes(name)) list.push(name);
  }
  return found;
}
