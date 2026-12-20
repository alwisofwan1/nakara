import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { FactoryDto } from "../../src/web/api.ts";
import {
  activityQuery,
  agentsQuery,
  automationsQuery,
  connectorsQuery,
  definitionQuery,
} from "../lib/api";
import { Icon, type IconName } from "../ui/icons";
import { FactoryAvatar, PausedChip } from "./factory";
import { useOpenPalette } from "./palette";

type TabRoute =
  | "/f/$slug/threads"
  | "/f/$slug/activity"
  | "/f/$slug/blueprint"
  | "/f/$slug/agents"
  | "/f/$slug/automations"
  | "/f/$slug/connectors"
  | "/f/$slug/definition"
  | "/f/$slug/settings";

/** One page of the factory; its count, if any, is what the page lists. */
function Tab({
  slug,
  to,
  icon,
  label,
  count,
  attention,
}: {
  slug: string;
  to: TabRoute;
  icon: IconName;
  label: string;
  count?: number | undefined;
  /** The count asks for the Operator (Definition's warnings). */
  attention?: boolean;
}) {
  return (
    <Link
      role="tab"
      className="channel-tab"
      to={to}
      params={{ slug }}
      aria-selected={false}
      activeProps={{ "aria-selected": true }}
    >
      <Icon name={icon} className="channel-tab-icon" />
      {label}
      {Boolean(count) && (
        <span
          className={attention ? "tab-count tab-count-attention" : "tab-count"}
        >
          {count}
        </span>
      )}
    </Link>
  );
}

/**
 * Every factory page's header: the factory as a channel, and its pages as
 * tabs. Each tab is the page's own route, so links keep working.
 */
export function ChannelHeader({ factory }: { factory: FactoryDto }) {
  const { slug } = factory;
  const openPalette = useOpenPalette();
  const open = useQuery(activityQuery(slug)).data?.summary.open;
  const agents = useQuery(agentsQuery(slug)).data;
  const automations = useQuery(automationsQuery(slug)).data;
  const definition = useQuery(definitionQuery(slug)).data;
  const connectors = useQuery(connectorsQuery(slug)).data?.servers.filter(
    (s) => s.conversation,
  ).length;
  const problems = definition
    ? definition.errors.length + definition.warnings.length
    : 0;
  return (
    <header className="channel-header">
      <div className="channel-top">
        <FactoryAvatar
          name={factory.name}
          color={factory.avatarColor}
          size="md"
        />
        <div className="min-w-0 flex-1">
          <h2 className="channel-name" title={factory.name}>
            {slug}
            {factory.paused && <PausedChip />}
          </h2>
          {/* factory.yaml's description, under the name. */}
          {factory.description && (
            <p className="channel-description" title={factory.description}>
              {factory.description}
            </p>
          )}
        </div>
        <button
          type="button"
          className="channel-icon"
          aria-label="Search"
          title="Search"
          onClick={openPalette}
        >
          <Icon name="search" className="size-icon-rail" />
        </button>
        <Link
          className="channel-icon"
          to="/f/$slug/settings"
          params={{ slug }}
          aria-label="Factory settings"
          title="Factory settings"
        >
          <Icon name="sliders" className="size-icon-rail" />
        </Link>
      </div>
      <div className="channel-tabs" role="tablist" aria-label="Factory pages">
        <Tab
          slug={slug}
          to="/f/$slug/threads"
          icon="message-square"
          label="Threads"
          count={open}
        />
        <Tab slug={slug} to="/f/$slug/activity" icon="chart" label="Activity" />
        <Tab
          slug={slug}
          to="/f/$slug/blueprint"
          icon="workflow"
          label="Blueprint"
        />
        <Tab
          slug={slug}
          to="/f/$slug/agents"
          icon="bot"
          label="Agents"
          count={agents?.length}
        />
        <Tab
          slug={slug}
          to="/f/$slug/automations"
          icon="zap"
          label="Automations"
          count={automations?.length}
        />
        <Tab
          slug={slug}
          to="/f/$slug/connectors"
          icon="plug"
          label="Connectors"
          count={connectors}
        />
        <Tab
          slug={slug}
          to="/f/$slug/definition"
          icon="code-xml"
          label="Definition"
          count={problems}
          attention
        />
        <Tab
          slug={slug}
          to="/f/$slug/settings"
          icon="sliders"
          label="Settings"
        />
      </div>
    </header>
  );
}
