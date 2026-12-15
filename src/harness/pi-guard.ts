// A pi extension (loaded with `pi -e`) that holds a factory run to the tool
// rules Claude Code takes as --allowedTools and --disallowedTools: pi has no
// permission modes of its own. The rules arrive as JSON in NAKARA_PI_RULES.
// Pi loads this file on its own, in a container too, so it imports nothing.
//
// Rules use Claude Code's spelling: a tool (`Bash`, `Read`, `Edit`, `Write`,
// `Grep`, `Glob`), a command prefix (`Bash(gh pr merge:*)`), an exact command
// (`Bash(git status)`), a whole MCP server (`mcp__nakara`) or one of its tools
// (`mcp__nakara__post`). Like Claude Code's, the Bash rules match each command
// of a compound line, so they hold against a careless agent; a shell can
// always spell a command some other way (`sh -c '…'`). The container is the
// sandbox, as it is for the other harnesses.

export interface PiRules {
  /** When set, only these tools run (Claude Code's dontAsk with an allowlist). */
  allowed?: string[] | undefined;
  disallowed?: string[] | undefined;
}

/** pi's built-in tools under the names Claude Code's rules use. */
const CLAUDE_NAMES: Record<string, string> = {
  bash: "Bash",
  read: "Read",
  edit: "Edit",
  write: "Write",
  grep: "Grep",
  find: "Glob",
  ls: "Glob",
};

/** A shell line's commands: split at &&, ||, ;, |, & and newlines, without leading VAR=value. */
export function commandsOf(line: string): string[] {
  return line
    .split(/&&|\|\||[;|&\n]/)
    .map((c) =>
      c
        .trim()
        .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "")
        .replace(/\s+/g, " "),
    )
    .filter(Boolean);
}

/** Whether one command matches a Bash rule's content (`gh pr merge:*` or an exact command). */
function commandMatches(command: string, pattern: string): boolean {
  if (pattern.endsWith(":*")) {
    const prefix = pattern.slice(0, -2).replace(/\s+/g, " ").trim();
    return command === prefix || command.startsWith(`${prefix} `);
  }
  return command === pattern.replace(/\s+/g, " ").trim();
}

/** What a shell can hide a command in; an allowlisted line must have none. */
const HIDDEN = /`|\$\(|<\(|>\(|>|<|\n/;

/** Why a tool call breaks the rules, or null when it may run. */
export function refusal(
  rules: PiRules,
  tool: string,
  input: unknown,
): string | null {
  const name = CLAUDE_NAMES[tool] ?? tool;
  const command =
    name === "Bash"
      ? String((input as { command?: unknown } | null)?.command ?? "")
      : "";
  const commands = name === "Bash" ? commandsOf(command) : [];
  const bashRule = (rule: string) => /^Bash\((.*)\)$/s.exec(rule)?.[1];
  const matches = (rule: string, cmd?: string): boolean => {
    const inner = bashRule(rule);
    if (inner !== undefined)
      return name === "Bash" && cmd !== undefined && commandMatches(cmd, inner);
    if (rule === name) return true;
    // A server's name stands for all of its tools.
    if (rule.startsWith("mcp__") && !rule.slice(5).includes("__"))
      return name.startsWith(`${rule}__`);
    if (rule.endsWith("__*")) return name.startsWith(rule.slice(0, -1));
    return false;
  };

  for (const rule of rules.disallowed ?? []) {
    if (bashRule(rule) === undefined) {
      if (matches(rule)) return `${name} is not allowed in this run.`;
    } else if (commands.some((c) => matches(rule, c)))
      return `\`${bashRule(rule)}\` is not allowed in this run.`;
  }
  const allowed = rules.allowed;
  if (!allowed) return null;
  if (allowed.some((rule) => bashRule(rule) === undefined && matches(rule)))
    return null;
  if (name !== "Bash") return `${name} is not among this run's allowed tools.`;
  if (HIDDEN.test(command.trim()))
    return "Only plain commands run here: no substitution, redirection or line breaks.";
  const outside = commands.find(
    (c) => !allowed.some((rule) => matches(rule, c)),
  );
  return outside === undefined && commands.length
    ? null
    : `\`${outside ?? command}\` is not among this run's allowed commands.`;
}

interface Pi {
  on(
    event: "tool_call",
    handler: (event: {
      toolName: string;
      input: unknown;
    }) => { block: true; reason: string } | undefined,
  ): void;
}

export default function nakaraGuard(pi: Pi): void {
  const rules = JSON.parse(process.env.NAKARA_PI_RULES ?? "{}") as PiRules;
  pi.on("tool_call", (event) => {
    const why = refusal(rules, event.toolName, event.input);
    return why ? { block: true, reason: why } : undefined;
  });
}
