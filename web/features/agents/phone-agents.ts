// What the Agents pages say on a phone (#44), as pure functions.
import type { agentsQuery } from "../../lib/api";
import type { AgentType } from "../../../src/web/api.ts";

export type AgentSummary = NonNullable<
  Awaited<ReturnType<NonNullable<ReturnType<typeof agentsQuery>["queryFn"]>>>
>[number];

/** The Foreman, who leads the page, and the team under it. */
export function agentTeam<T extends { type: string }>(
  agents: readonly T[],
): { foreman: T | undefined; team: T[] } {
  const foreman = agents.find((agent) => agent.type === "FOREMAN");
  return { foreman, team: agents.filter((agent) => agent !== foreman) };
}

/** What an agent runs on: "claude · opus", or its harness alone. */
export const agentModel = (agent: {
  harness: string;
  model: string | null;
}): string => [agent.harness, agent.model].filter(Boolean).join(" · ");

export const agentLetter = (name: string): string =>
  (name[0] ?? "?").toUpperCase();

/** The key of an agent's colour; a type this client does not know is custom. */
export const agentColour = (
  type: string,
  colours: Readonly<Record<AgentType, string>>,
): string =>
  Object.hasOwn(colours, type) ? colours[type as AgentType] : colours.CUSTOM;
