import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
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
import { configureMark } from "./phone-layout";

type TabRoute =
  | "/f/$slug/threads"
  | "/f/$slug/activity"
  | "/f/$slug/agents"
  | "/f/$slug/automations";

/** One page of the factory; its count, if any, is what the page lists. */
function Tab({
  slug,
  to,
  label,
  count,
}: {
  slug: string;
  to: TabRoute;
  label: string;
  count?: number | undefined;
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
      {label}
      {Boolean(count) && <span className="tab-count">{count}</span>}
    </Link>
  );
}

type ConfigRoute =
  | "/f/$slug/blueprint"
  | "/f/$slug/connectors"
  | "/f/$slug/definition"
  | "/f/$slug/lessons"
  | "/f/$slug/settings";

/** The factory's setup pages, behind one Configure menu. */
const CONFIG: { to: ConfigRoute; icon: IconName; label: string }[] = [
  { to: "/f/$slug/blueprint", icon: "workflow", label: "Blueprint" },
  { to: "/f/$slug/connectors", icon: "plug", label: "Connectors" },
  { to: "/f/$slug/definition", icon: "code-xml", label: "Definition" },
  { to: "/f/$slug/lessons", icon: "sparkles", label: "Lessons" },
  { to: "/f/$slug/settings", icon: "sliders", label: "Settings" },
];

/**
 * Blueprint, Connectors, Definition, Lessons and Settings as one menu: pages the
 * Operator sets up once, kept out of the daily tabs. Marked current while one
 * of them is open; Definition's problems show on it, as they did on its tab.
 */
export function ConfigureMenu({
  slug,
  connectors,
  problems,
  phone = false,
}: {
  slug: string;
  connectors: number | undefined;
  problems: number;
  /** An icon button in the phone's header (#43). */
  phone?: boolean;
}) {
  const current = useMatchRoute();
  const active = CONFIG.some(({ to }) =>
    Boolean(current({ to, params: { slug }, fuzzy: true })),
  );
  const mark = configureMark({ configPage: active, problems });
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={phone ? "phone-button phone-configure" : "channel-tab"}
        data-active={mark.current || undefined}
        aria-label={phone ? "Configure" : undefined}
        aria-current={phone && mark.current ? "page" : undefined}
        aria-describedby={mark.count ? `${slug}-config-problems` : undefined}
      >
        {phone ? <Icon name="sliders" className="size-avatar" /> : "Configure"}
        {mark.count && (
          <span className="tab-count tab-count-attention" aria-hidden="true">
            {mark.count}
          </span>
        )}
        {!phone && <Icon name="chevron-down" className="channel-tab-icon" />}
        {mark.count && (
          <span id={`${slug}-config-problems`} hidden>
            {problems} definition {problems === 1 ? "problem" : "problems"}
          </span>
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={phone ? "end" : "start"}
          sideOffset={4}
          collisionPadding={phone ? 8 : 0}
          className={phone ? "menu phone-menu" : "menu"}
        >
          {CONFIG.map(({ to, icon, label }) => (
            <DropdownMenu.Item key={to} asChild className="menu-item menu-link">
              <Link to={to} params={{ slug }}>
                <Icon
                  name={icon}
                  className="size-icon-sm shrink-0 text-muted"
                />
                <span className="flex-1">{label}</span>
                {label === "Connectors" && Boolean(connectors) && (
                  <span className="text-caption text-muted tabular-nums">
                    {connectors}
                  </span>
                )}
                {label === "Definition" && problems > 0 && (
                  <span className="tab-count tab-count-attention">
                    {problems}
                  </span>
                )}
              </Link>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** What the header's tabs, or a phone's navigation (#43), count. */
export function useChannelCounts(slug: string) {
  const definition = useQuery(definitionQuery(slug)).data;
  return {
    open: useQuery(activityQuery(slug)).data?.summary.open,
    agents: useQuery(agentsQuery(slug)).data?.length,
    automations: useQuery(automationsQuery(slug)).data?.length,
    connectors: useQuery(connectorsQuery(slug)).data?.servers.filter(
      (s) => s.conversation,
    ).length,
    problems: definition
      ? definition.errors.length + definition.warnings.length
      : 0,
  };
}

/**
 * Every factory page's header, on one line: the factory as a channel, its
 * daily pages as tabs and its setup pages behind Configure. Each tab is the
 * page's own route, so links keep working. The description is the name's
 * title; search is the top bar's.
 */
export function ChannelHeader({ factory }: { factory: FactoryDto }) {
  const { slug } = factory;
  const { open, agents, automations, connectors, problems } =
    useChannelCounts(slug);
  return (
    <header className="channel-header">
      {/* The name's title is the factory's name; the description is the avatar's. */}
      <h2 className="channel-name" title={factory.name}>
        <span title={factory.description || undefined} className="flex">
          <FactoryAvatar
            name={factory.name}
            color={factory.avatarColor}
            size="md"
          />
        </span>
        {slug}
        {factory.paused && <PausedChip />}
      </h2>
      <div className="channel-tabs" role="tablist" aria-label="Factory pages">
        <Tab slug={slug} to="/f/$slug/threads" label="Threads" count={open} />
        <Tab slug={slug} to="/f/$slug/activity" label="Activity" />
        <Tab slug={slug} to="/f/$slug/agents" label="Agents" count={agents} />
        <Tab
          slug={slug}
          to="/f/$slug/automations"
          label="Automations"
          count={automations}
        />
        <span className="channel-tab-sep" aria-hidden="true" />
        <ConfigureMenu
          slug={slug}
          connectors={connectors}
          problems={problems}
        />
      </div>
    </header>
  );
}
