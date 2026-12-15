/**
 * The commands a composer offers on `/` (#181): each answered from data, or
 * acting as the Inbox does, with no Foreman. The server's list
 * (src/web/commands.ts CHAT_COMMANDS) is checked to name the same ones.
 */
export const COMMANDS = [
  { name: "inbox", args: "", about: "What needs you" },
  { name: "prs", args: "", about: "Open pull requests" },
  { name: "status", args: "#id", about: "A Work Item's state" },
  { name: "report", args: "", about: "Today's numbers" },
  { name: "approve", args: "#id", about: "Approve its spec" },
  { name: "answer", args: "#id text", about: "Answer its question" },
  { name: "changes", args: "#id text", about: "Ask for changes to its spec" },
  { name: "stop", args: "#id", about: "Stop its running runs" },
  { name: "work", args: "", about: "Draft a Work Item from this Conversation" },
] as const;

/** The command being typed: `/` and a word at the very start, caret after it. */
export function commandAt(text: string, caret: number) {
  const match = /^\/(\w*)$/.exec(text.slice(0, caret));
  return match ? { start: 0, query: match[1] ?? "" } : null;
}
