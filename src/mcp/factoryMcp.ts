// Stdio MCP server that Claude Code spawns for one foreman turn. Each tool
// checks the policy against the turn's state snapshot and appends accepted
// actions to a JSONL file; the orchestrator applies them after the turn ends
// (and re-checks them). Tools never block on long work, so MCP timeouts are moot.
import {
  closeSync,
  constants,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { check, type Action } from "../domain/policy.ts";
import type { RecordedAction, TurnSnapshot } from "./types.ts";

const statePath = process.env.NAKARA_STATE;
const actionsPath = process.env.NAKARA_ACTIONS;
if (!statePath || !actionsPath)
  throw new Error("NAKARA_STATE and NAKARA_ACTIONS are required");

const snapshot = JSON.parse(readFileSync(statePath, "utf8")) as TurnSnapshot;
let state = snapshot.policy;

const record = (entry: RecordedAction) => {
  // Never through a symlink planted in its place.
  const fd = openSync(
    actionsPath,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_APPEND |
      constants.O_NOFOLLOW,
  );
  try {
    writeSync(fd, `${JSON.stringify(entry)}\n`);
  } finally {
    closeSync(fd);
  }
};
const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t }],
  isError,
});

function submit(action: Action, accepted: string) {
  const verdict = check(state, action, snapshot.repositories);
  if (!verdict.ok) {
    record({ action, accepted: false, reason: verdict.reason });
    return text(`Refused by factory policy: ${verdict.reason}`, true);
  }
  state = verdict.next;
  record({ action, accepted: true });
  return text(accepted);
}

function agentFor(name: string) {
  const agent = snapshot.agents.find((a) => a.name === name);
  if (!agent)
    return {
      error: `Unknown agent "${name}". Available: ${snapshot.agents.map((a) => a.name).join(", ")}`,
    };
  if (agent.spawnableBy && !agent.spawnableBy.includes(snapshot.foreman))
    return { error: `Agent "${name}" cannot be dispatched by the foreman.` };
  return { agent };
}

const server = new McpServer({ name: "nakara", version: "0.1.0" });

server.registerTool(
  "dispatch_agent",
  {
    description:
      "Start a new conversation with a factory agent. Runs asynchronously: end your turn after dispatching; you are woken with the agent's report. The brief must be self-contained.",
    inputSchema: {
      agent: z.string(),
      brief: z.string().min(1),
      ...(snapshot.policy.branchRules && {
        repository: z
          .string()
          .optional()
          .describe("owner/name of the repository the work is in"),
        branch_values: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            "What the repository's branch name format asks for, by name; see your system prompt",
          ),
      }),
    },
  },
  async ({
    agent,
    brief,
    repository,
    branch_values,
  }: {
    agent: string;
    brief: string;
    repository?: string;
    branch_values?: Record<string, string>;
  }) => {
    const found = agentFor(agent);
    if ("error" in found) return text(found.error ?? "", true);
    return submit(
      {
        type: "dispatch_agent",
        agent,
        agentType: found.agent.type,
        brief,
        ...(repository && { repository }),
        ...(branch_values && { branchValues: branch_values }),
      },
      `Dispatched ${agent}. End your turn now; its report will wake you.`,
    );
  },
);

server.registerTool(
  "follow_up",
  {
    description:
      "Send a message to an agent's existing conversation (answers, review findings, CI failures, spec feedback). The agent keeps its context. Asynchronous like dispatch_agent. With push_only, Nakara sends the implementation agent its own push-only prompt instead of the message; available once after a handoff is refused because the work is not on the PR, and not counted toward the revision cap. With human_feedback, the message answers human feedback on the pull request (a pr_feedback event): only for the implementation agent, accepted while such feedback is unanswered, and not counted toward the revision cap (the budget and the run limit still apply).",
    inputSchema: {
      agent: z.string(),
      message: z.string().min(1),
      push_only: z.boolean().optional(),
      human_feedback: z.boolean().optional(),
    },
  },
  async ({ agent, message, push_only, human_feedback }) => {
    const found = agentFor(agent);
    if ("error" in found) return text(found.error ?? "", true);
    if (!snapshot.agentsWithSessions.includes(agent))
      return text(
        `${agent} has no conversation in this work item yet; use dispatch_agent.`,
        true,
      );
    return submit(
      {
        type: "follow_up",
        agent,
        agentType: found.agent.type,
        message,
        ...(push_only && { pushOnly: true }),
        ...(human_feedback && { humanFeedback: true }),
      },
      `Sent to ${agent}. End your turn now; its report will wake you.`,
    );
  },
);

if (snapshot.policy.workChange)
  server.registerTool(
    "change_work",
    {
      description:
        "Change the repository or the branch the code goes to, while no pull request is open. The reason is shown to the Operator.",
      inputSchema: {
        repository: z
          .string()
          .optional()
          .describe("owner/name; leave out to keep the repository"),
        branch: z
          .string()
          .optional()
          .describe(
            "The branch; leave out to name it by the repository's format",
          ),
        branch_values: z.record(z.string(), z.string()).optional(),
        reason: z.string().min(1).max(500),
      },
    },
    async ({ repository, branch, branch_values, reason }) =>
      submit(
        {
          type: "change_work",
          reason,
          ...(repository && { repository }),
          ...(branch && { branch }),
          ...(branch_values && { branchValues: branch_values }),
        },
        "Changed. The next agent you dispatch works there.",
      ),
  );

if (snapshot.policy.ruleState)
  server.registerTool(
    "propose_rule",
    {
      description:
        "Propose a lasting rule for one repository of this factory. Give exactly one of base_branch, branch_name, setup or meta. The Operator decides; it never changes this work item.",
      inputSchema: {
        repository: z.string().describe("owner/name"),
        base_branch: z
          .string()
          .optional()
          .describe("The branch that pull requests target"),
        branch_name: z
          .string()
          .optional()
          .describe(
            "The format of branch names, e.g. {type:feat|fix}/{ticket}-{title}",
          ),
        setup: z
          .array(z.string())
          .optional()
          .describe(
            "Every command that prepares a new clone, in order; it replaces the present setup",
          ),
        meta: z
          .literal(true)
          .optional()
          .describe(
            "This repository holds the shared instructions, and the others go inside its folder",
          ),
        reason: z
          .string()
          .min(1)
          .max(500)
          .describe("What you saw that supports it"),
      },
    },
    async ({ repository, base_branch, branch_name, setup, meta, reason }) => {
      const given = (
        [
          ["baseBranch", base_branch],
          ["branchName", branch_name],
          ["setup", setup],
          ["meta", meta],
        ] as const
      ).flatMap(([field, value]) =>
        value === undefined ? [] : [{ field, value }],
      );
      const [rule] = given;
      if (!rule || given.length > 1)
        return text(
          "Give exactly one of base_branch, branch_name, setup or meta.",
          true,
        );
      return submit(
        { type: "propose_rule", repository, ...rule, reason },
        "Proposed. The Operator decides later: go on with the work.",
      );
    },
  );

server.registerTool(
  "post_update",
  {
    description:
      "Send a message to the requester (shown in the work item and mirrored to the source issue). Use one voice; never mention internal agents.",
    inputSchema: { message: z.string().min(1) },
  },
  async ({ message }) => submit({ type: "post_update", message }, "Posted."),
);

server.registerTool(
  "ask_human",
  {
    description:
      "Ask the requester a question and pause the work item until they answer. Batch questions into one call. Offer likely answers as options; the requester can pick one or write their own.",
    inputSchema: {
      question: z.string().min(1),
      options: z.array(z.string().min(1).max(200)).max(6).optional(),
    },
  },
  async ({ question, options }) =>
    submit(
      { type: "ask_human", question, ...(options?.length && { options }) },
      "Question queued in the factory inbox. End your turn.",
    ),
);

server.registerTool(
  "request_spec_approval",
  {
    description:
      "Ask the human to approve the drafted spec. Implementation is blocked until they approve.",
    inputSchema: { spec_pr_url: z.string().min(1), summary: z.string().min(1) },
  },
  async ({ spec_pr_url, summary }) =>
    submit(
      { type: "request_spec_approval", specPrUrl: spec_pr_url, summary },
      "Approval requested. End your turn; you will be woken with the decision.",
    ),
);

server.registerTool(
  "record_refs",
  {
    description:
      "Record the work item's tracking issue and/or pull request URL. Required before review and handoff.",
    inputSchema: {
      issue_url: z.string().optional(),
      pr_url: z.string().optional(),
    },
  },
  async ({ issue_url, pr_url }) =>
    submit(
      {
        type: "record_refs",
        ...(issue_url ? { issueUrl: issue_url } : {}),
        ...(pr_url ? { prUrl: pr_url } : {}),
      },
      "Recorded.",
    ),
);

server.registerTool(
  "handoff",
  {
    description:
      "Ask the Operator to confirm the merge of the finished pull request. The summary is what they decide on: what changed, what was checked, and any risk. Nakara merges when they confirm; completion follows the merge notification.",
    inputSchema: { pr_url: z.string().min(1), summary: z.string().min(1) },
  },
  async ({ pr_url, summary }) =>
    submit(
      { type: "handoff", prUrl: pr_url, summary },
      "Handoff requested; CI is checked before it is applied. End your turn.",
    ),
);

server.registerTool(
  "complete_task",
  {
    description:
      "Close the work item after its PR merged, or after answering a request that needed no PR. Idempotent.",
    inputSchema: { summary: z.string().min(1) },
  },
  async ({ summary }) =>
    submit({ type: "complete_task", summary }, "Completed."),
);

await server.connect(new StdioServerTransport());
