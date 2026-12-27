import { useSuspenseQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  type ErrorComponentProps,
  Link,
} from "@tanstack/react-router";
import { Pending, RouteError } from "../app/fallbacks";
import { usePhone } from "../app/phone";
import {
  PhoneHead,
  PhonePending,
  PhoneRouteError,
  PhoneState,
} from "../app/phone-page";
import { headAction } from "../app/phone-page-state";
import { AGENT_TILE } from "../app/sidebar";
import {
  type AgentSummary,
  agentColour,
  agentLetter,
  agentModel,
  agentTeam,
} from "../features/agents/phone-agents";
import { agentsQuery, loadPage } from "../lib/api";
import { EmptyState } from "../ui/empty-state";
import { Icon } from "../ui/icons";

export const Route = createFileRoute("/f/$slug/agents/")({
  loader: ({ context, params }) =>
    loadPage(context.queryClient, agentsQuery(params.slug)),
  component: Agents,
  pendingComponent: AgentsPending,
  errorComponent: AgentsError,
  staticData: { title: "Agents" },
});

function AgentsPending() {
  return usePhone() ? <PhonePending label="Agents" /> : <Pending />;
}

function AgentsError(props: ErrorComponentProps) {
  const { slug } = Route.useParams();
  return usePhone() ? (
    <PhoneRouteError
      label="Agents"
      title="Agents unavailable"
      error={props.error}
      load={(client) => client.fetchQuery(agentsQuery(slug))}
    />
  ) : (
    <RouteError {...props} />
  );
}

function Agents() {
  const { slug } = Route.useParams();
  const { data } = useSuspenseQuery(agentsQuery(slug));
  if (usePhone()) return <PhoneAgents slug={slug} agents={data} />;
  return (
    <section>
      <h1 className="mb-6 text-page-title font-semibold">Agents</h1>
      {!data.length ? (
        <EmptyState
          icon="bot"
          title="No agents"
          action={
            <Link
              to="/f/$slug/agents/new"
              params={{ slug }}
              className="primary flex items-center gap-1"
            >
              <Icon name="plus" className="h-icon w-icon" />
              New agent
            </Link>
          }
        >
          A factory needs a foreman. Start from the example tree or create one.
        </EmptyState>
      ) : (
        <>
          <ul className="agent-tree">
            {data.map((agent) => (
              <li
                key={agent.name}
                className={agent.type === "FOREMAN" ? "" : "agent-child"}
              >
                <Link
                  className="agent-card"
                  to="/f/$slug/agents/$name"
                  params={{ slug, name: agent.name }}
                >
                  <span
                    className={`agent-tile agent-${agent.type.toLowerCase()}`}
                    aria-hidden="true"
                  >
                    {agent.type === "FOREMAN" ? "◇" : "⌘"}
                  </span>
                  <span className="agent-name">
                    <strong>{agent.name}</strong>
                    <span className="block text-meta text-muted">
                      {agent.description}
                    </span>
                  </span>
                  <span className="agent-chip">
                    {agent.harness}
                    {agent.model && ` · ${agent.model}`}
                  </span>
                  <span aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
          <Link
            to="/f/$slug/agents/new"
            params={{ slug }}
            className="new-agent"
          >
            + New agent
          </Link>
        </>
      )}
    </section>
  );
}

/**
 * The agents on a phone (#44): the Foreman leads from the violet field, and
 * its team stands on the sheet, which shows the tree without its lines.
 */
function PhoneAgents({
  slug,
  agents,
}: {
  slug: string;
  agents: AgentSummary[];
}) {
  const { foreman, team } = agentTeam(agents);
  const empty = agents.length === 0;
  const newAgent = (className: string) => (
    <Link to="/f/$slug/agents/new" params={{ slug }} className={className}>
      <Icon name="plus" className="size-icon-sm" />
      New agent
    </Link>
  );
  return (
    <section className="phone-page">
      <PhoneHead
        label="Agents"
        main={foreman && <ForemanLink slug={slug} name={foreman.name} />}
        note={
          foreman && (
            <>
              <p className="phone-head-about">{foreman.description}</p>
              <span className="phone-head-tag">{agentModel(foreman)}</span>
            </>
          )
        }
        action={headAction({ empty }) && newAgent("phone-head-pill")}
      />
      <div className="phone-body">
        {empty ? (
          <PhoneState icon="bot" title="No agents" action={newAgent("primary")}>
            A factory needs a foreman. Start from the example tree or create
            one.
          </PhoneState>
        ) : (
          <ul>
            {team.map((agent) => (
              <li key={agent.name} className="phone-row phone-item">
                <span
                  className={`phone-disc text-on-accent ${agentColour(agent.type, AGENT_TILE)}`}
                  aria-hidden="true"
                >
                  {agentLetter(agent.name)}
                </span>
                <div className="phone-row-body">
                  <h2 className="thread-title">
                    <Link
                      to="/f/$slug/agents/$name"
                      params={{ slug, name: agent.name }}
                    >
                      {agent.name}
                    </Link>
                  </h2>
                  <p className="phone-row-facts phone-item-clamp-3">
                    {agent.description}
                  </p>
                  <p className="thread-tags">
                    <span className="thread-tag font-mono">
                      {agentModel(agent)}
                    </span>
                  </p>
                </div>
                <Icon name="chevron-down" className="phone-item-chevron" />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The Foreman's name in the head; its link covers the note and the chevron. */
function ForemanLink({ slug, name }: { slug: string; name: string }) {
  return (
    <Link
      to="/f/$slug/agents/$name"
      params={{ slug, name }}
      className="phone-head-lead"
    >
      {name}
      <Icon name="chevron-down" className="phone-head-chevron" />
    </Link>
  );
}
