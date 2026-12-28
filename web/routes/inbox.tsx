import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { InboxKind, ThreadItemDto } from "../../src/web/api.ts";
import { FactoryFilter, factorySearch, useFactories } from "../app/factory";
import { usePhone } from "../app/phone";
import {
  DoneFold,
  EntryRow,
  Group,
  ItemRow,
  KIND,
  Note,
  RowList,
} from "../features/inbox/inbox-list";
import { ItemThread } from "../features/threads/item-thread";
import { InboxThread, NoThread } from "../features/inbox/inbox-thread";
import {
  BudgetRow,
  LessonRow,
  LoginRow,
  ReachRow,
  RulesRow,
  ConnectorAlertRow,
} from "../features/inbox/notices";
import { activityQuery, inboxQuery } from "../lib/api";

const KINDS = ["spec", "question", "pr", "failed"] as const;

type Search = { kind?: InboxKind; item?: number; factory?: string };

export const Route = createFileRoute("/inbox")({
  staticData: { title: "Inbox" },
  // Unknown kinds or ids fall back to the whole list with no thread open.
  validateSearch: (raw: Record<string, unknown>): Search => ({
    kind: KINDS.find((kind) => kind === raw.kind),
    item:
      typeof raw.item === "number" && Number.isInteger(raw.item) && raw.item > 0
        ? raw.item
        : undefined,
    factory: factorySearch(raw.factory),
  }),
  loaderDeps: ({ search }) => ({ factory: search.factory }),
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(inboxQuery(deps.factory));
  },
  component: Inbox,
});

type Listed = { item: ThreadItemDto; factory: string };
const newestFirst = (a: Listed, b: Listed) =>
  b.item.updatedAt.localeCompare(a.item.updatedAt) || b.item.id - a.item.id;

/**
 * What waits on the Operator across factories, as a list beside the selected
 * work item's thread: needs-you entries, lessons, work in flight and done work.
 */
function Inbox() {
  const { kind, item, factory } = Route.useSearch();
  const { data, isError } = useQuery({
    ...inboxQuery(factory),
    placeholderData: keepPreviousData,
  });
  const navigate = useNavigate({ from: Route.fullPath });
  const phone = usePhone();
  // In flight and Done come from each factory's own item list.
  const factories = useFactories().filter(
    (f) => !factory || f.slug === factory,
  );
  const activity = useQueries({
    queries: factories.map((f) => activityQuery(f.slug)),
  });
  const waiting = new Set(data?.entries.map((entry) => entry.itemId));
  const listed: Listed[] = factories.flatMap((f, index) =>
    (activity[index]?.data?.items ?? [])
      .filter((one) => !waiting.has(one.id))
      .map((one) => ({ item: one, factory: f.slug })),
  );
  const flight = listed
    .filter(({ item: one }) => one.group !== "complete")
    .sort(newestFirst);
  const done = listed
    .filter(({ item: one }) => one.group === "complete")
    .sort(newestFirst);
  const entries = (data?.entries ?? []).filter(
    (entry) => !kind || entry.kind === kind,
  );
  // Beside the list, the page opens with its first waiting item's thread. Once
  // per visit, so closing a thread leaves it closed; and not where the list
  // stands alone (inbox.css hides the empty side below the drawer width).
  const empty = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  const first = entries[0]?.itemId;
  const loaded = Boolean(data);
  useEffect(() => {
    if (!loaded || opened.current) return;
    opened.current = true;
    if (item || !first || !empty.current) return;
    if (getComputedStyle(empty.current).display === "none") return;
    void navigate({
      search: (prev) => ({ ...prev, item: first }),
      replace: true,
      resetScroll: false,
    });
  }, [loaded, item, first, navigate]);

  // Only a link opens it here on a phone: the list leads to the channel.
  if (phone && item) return <ItemThread key={item} id={item} />;
  return (
    <div className="inbox" data-selected={item ? "" : undefined}>
      <section className="inbox-list" aria-labelledby="inbox-title">
        <div className="inbox-head">
          <div className="inbox-head-row">
            <h1 id="inbox-title" className="inbox-title">
              {phone ? "Needs you" : "Inbox"}
            </h1>
            {data && (
              <span className="text-meta text-faint">
                {data.counts.all} waiting on you
              </span>
            )}
          </div>
          {data && (
            <fieldset className="inbox-pills">
              <legend className="sr-only">Filter by kind</legend>
              {([undefined, ...KINDS] as const).map((value) => (
                <button
                  key={value ?? "all"}
                  type="button"
                  className="filter-pill"
                  aria-pressed={kind === value}
                  onClick={() =>
                    navigate({
                      search: (prev) => ({ ...prev, kind: value }),
                      resetScroll: false,
                    })
                  }
                >
                  {value ? KIND[value].pill : "All"}{" "}
                  <span className="filter-pill-count">
                    {data.counts[value ?? "all"]}
                  </span>
                </button>
              ))}
            </fieldset>
          )}
          <FactoryFilter
            value={factory}
            onChange={(value) =>
              navigate({
                search: (prev) => ({
                  ...prev,
                  factory: value,
                  item: undefined,
                }),
              })
            }
          />
        </div>
        {!data ? (
          <p role="status" className="inbox-note">
            {isError ? "Inbox unavailable. Retrying…" : "Loading the inbox…"}
          </p>
        ) : (
          <>
            {!kind &&
              data.reach.length +
                data.logins.length +
                data.budget.length +
                data.connectors.length +
                data.rules.length >
                0 && (
                <div className="inbox-notices">
                  {data.reach.length > 0 && (
                    <ul className="grid gap-2" aria-label="Wider reach">
                      {data.reach.map((held) => (
                        <li key={held.factory}>
                          <ReachRow held={held} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {data.logins.length > 0 && (
                    <ul className="grid gap-2" aria-label="Harness logins">
                      {data.logins.map((login) => (
                        <li key={login.harness}>
                          <LoginRow login={login} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {data.connectors.length > 0 && (
                    <ul className="grid gap-2" aria-label="Failing connectors">
                      {data.connectors.map((alert) => (
                        <li key={`${alert.factory}-${alert.connector}`}>
                          <ConnectorAlertRow alert={alert} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {data.rules.length > 0 && (
                    <ul className="grid gap-2" aria-label="Proposed rules">
                      {data.rules.map((news) => (
                        <li key={news.factory}>
                          <RulesRow news={news} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {data.budget.length > 0 && (
                    <ul className="grid gap-2" aria-label="Daily budget">
                      {data.budget.map((held) => (
                        <li key={held.factory}>
                          <BudgetRow held={held} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            <Group label="Needs you" dot="bg-attn-dot">
              {entries.length > 0 ? (
                <RowList label="Needs you">
                  {entries.map((entry) => (
                    <EntryRow
                      key={entry.itemId}
                      entry={entry}
                      selected={entry.itemId === item}
                    />
                  ))}
                </RowList>
              ) : (
                <Note check>
                  Nothing here waits on you.
                  {data.counts.all === 0 && (
                    <span className="block text-muted">
                      Spec approvals, questions and ready PRs will show up here
                      and on Telegram.
                    </span>
                  )}
                </Note>
              )}
            </Group>
            {!kind && data.lessons.length > 0 && (
              <Group label="Lessons to review" dot="bg-accent">
                <ul className="inbox-lessons" aria-label="Lessons">
                  {data.lessons.map((lesson) => (
                    <li key={lesson.id}>
                      <LessonRow lesson={lesson} />
                    </li>
                  ))}
                </ul>
              </Group>
            )}
            <Group label="In flight" dot="bg-live">
              {flight.length > 0 ? (
                <RowList label="In flight">
                  {flight.map(({ item: one, factory: slug }) => (
                    <ItemRow
                      key={one.id}
                      item={one}
                      factory={slug}
                      selected={one.id === item}
                    />
                  ))}
                </RowList>
              ) : (
                <Note>No Work Item is moving right now.</Note>
              )}
            </Group>
            <DoneFold items={done} selected={item} />
          </>
        )}
      </section>
      {item ? <InboxThread key={item} id={item} /> : <NoThread ref={empty} />}
    </div>
  );
}
