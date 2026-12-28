import { useQuery } from "@tanstack/react-query";
import { inboxQuery, runsQuery, statusQuery } from "../lib/api";
import { useFactories } from "./factory";
import { factoryState } from "./phone-nav";

/** What waits on the Operator over every factory, counted as the badge does. */
export function useWaiting() {
  const { data } = useQuery(inboxQuery());
  const byFactory = new Map<string, number>();
  const all = data
    ? [
        ...data.entries,
        ...data.reach,
        ...data.budget,
        ...data.lessons,
        ...data.logins,
        ...data.connectors,
        ...data.rules,
      ]
    : [];
  for (const { factory } of all)
    byFactory.set(factory, (byFactory.get(factory) ?? 0) + 1);
  return {
    loaded: data !== undefined,
    count: all.length,
    /** The Work Items among them, which Catch up goes through. */
    decisions: data?.entries ?? [],
    byFactory,
    /** Since when the oldest Work Item waits. */
    oldest: data?.entries
      .map(({ at }) => at)
      .sort()
      .at(0),
  };
}

/** Every run going on now, over every factory. */
export const useWorking = () =>
  useQuery(runsQuery({ status: "running" })).data?.runs ?? [];

/** Each factory in one line: broken, paused, working or quiet. */
export function useFactoryState() {
  const status = useQuery(statusQuery).data;
  const factories = useFactories();
  const working = useWorking();
  return (slug: string) => {
    const problems = status?.factories.find((f) => f.slug === slug);
    return factoryState({
      factory: factories.find((f) => f.slug === slug) ?? { paused: false },
      errors: problems && !problems.loaded ? problems.errors : null,
      working: working.filter((run) => run.factory === slug).length,
    });
  };
}
