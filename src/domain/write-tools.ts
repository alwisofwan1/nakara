// Which MCP tools look like writes (#24): a tool named for a change outside
// Nakara. A name is all Nakara knows of a tool, so this is a heuristic: the
// load warning, the foreman prompt and the audit log mark these, and the
// Foreman may hold them only in a sandbox. The credential the Operator gives
// the server is the real limit.

const WRITE_VERBS = new Set([
  "add",
  "append",
  "archive",
  "assign",
  "close",
  "comment",
  "create",
  "delete",
  "edit",
  "insert",
  "merge",
  "move",
  "patch",
  "post",
  "publish",
  "put",
  "react",
  "remove",
  "reply",
  "send",
  "set",
  "transition",
  "update",
  "upload",
  "upsert",
  "write",
]);

/** create_issue, issues-update or sendMessage: a tool named for a change. */
export const writesLike = (tool: string): boolean =>
  tool
    .split(/[_-]|(?=[A-Z])/)
    .some((word) => WRITE_VERBS.has(word.toLowerCase()));

/** The tool of an `mcp__<server>__<tool>` call name. */
export const mcpTool = (call: string): string =>
  call.split("__").slice(2).join("__") || call;
