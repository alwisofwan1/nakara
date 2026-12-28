import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";

import { useToast } from "../app/toast";
import {
  type Entry,
  listOf,
  Modal,
  type Scope,
  ScopePicker,
  scopeKeys,
  ToolPicker,
} from "../features/connectors/connector-form";
import {
  HealthLine,
  useConnectorTest,
} from "../features/connectors/connector-test";
import { homeConnectorsQuery, saveHomeConnector } from "../lib/api";
import { Icon } from "../ui/icons";

export const Route = createFileRoute("/home_/connectors")({
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(homeConnectorsQuery);
  },
  component: HomeConnectors,
  staticData: { title: "Connectors" },
});

type Data = Awaited<
  ReturnType<NonNullable<typeof homeConnectorsQuery.queryFn>>
>;
type Factory = Data["factories"][number];
type Server = Factory["servers"][number];

const STATUS = {
  applied: "applied",
  waiting: "waits for approval",
  "not applied": "not applied",
} as const;

function HomeConnectors() {
  const { data, isError, refetch } = useQuery(homeConnectorsQuery);
  const [adding, setAdding] = useState<Entry | null>(null);
  // Each catalog entry, then the custom servers by name, with the factories reading them.
  const rows = data
    ? [
        ...data.catalog.map((entry) => ({
          key: entry.id,
          title: entry.title,
          reads: entry.reads,
          entry,
          uses: uses(data.factories, (s) => s.catalog === entry.id),
        })),
        ...[
          ...new Set(
            data.factories.flatMap((f) =>
              f.servers.filter((s) => !s.catalog).map((s) => s.name),
            ),
          ),
        ].map((name) => ({
          key: `custom-${name}`,
          title: name,
          reads: "A custom MCP server.",
          entry: null,
          uses: uses(data.factories, (s) => !s.catalog && s.name === name),
        })),
      ]
    : [];
  // Failing first, then waiting, then in use, then the rest of the catalog (#243).
  const rank = (row: (typeof rows)[number]) => {
    const healths = row.uses.map((u) => u.server.health);
    return healths.includes("failing")
      ? 0
      : healths.includes("waiting")
        ? 1
        : healths.length
          ? 2
          : 3;
  };
  rows.sort((a, b) => rank(a) - rank(b));
  const waiting = data?.factories.filter((f) => f.pending) ?? [];
  return (
    <section className="connectors">
      <h1 className="page-name mb-3 text-page-title font-semibold">
        Connectors
      </h1>
      <p className="mb-6 text-muted">
        Every factory's Connectors: the MCP servers its Foreman reads in
        Conversations, only their read-only tools, with their health and use
        over the last 7 days. Failing ones come first. Add one to several
        factories at once; each waits for its own approval.
      </p>
      {isError && (
        <p role="alert">
          Unable to load the connectors.{" "}
          <button
            type="button"
            className="ghost"
            onClick={() => void refetch()}
          >
            Retry
          </button>
        </p>
      )}
      {!data && !isError && <p role="status">Loading connectors…</p>}
      {waiting.length > 0 && (
        <section
          className="banner attention mb-6 grid gap-1"
          aria-label="Waiting for approval"
        >
          <p className="font-semibold">Waiting for your approval</p>
          <ul className="grid gap-1">
            {waiting.map((f) => (
              <li key={f.slug}>
                <Link to="/f/$slug/connectors" params={{ slug: f.slug }}>
                  {f.slug}
                </Link>
                : {f.pending?.length} new{" "}
                {f.pending?.length === 1 ? "line" : "lines"} of reach
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && (
        <ul className="connector-list">
          {rows.map((row) => (
            <li key={row.key} className="connector-card">
              <div className="flex flex-wrap items-center gap-2">
                <Icon name="plug" className="size-icon-sm text-muted" />
                <span className="font-semibold">{row.title}</span>
                <span className="text-meta text-muted">{row.reads}</span>
                {row.entry && (
                  <button
                    type="button"
                    className="ml-auto"
                    disabled={
                      !data.factories.some(
                        (f) =>
                          f.editable &&
                          !row.uses.some((u) => u.factory.slug === f.slug),
                      )
                    }
                    onClick={() => setAdding(row.entry)}
                  >
                    Add to factories…
                  </button>
                )}
              </div>
              {row.uses.length ? (
                <ul className="hub-uses" aria-label={`${row.title} in`}>
                  {row.uses.map(({ factory, server }) => (
                    <HubUse
                      key={factory.slug}
                      slug={factory.slug}
                      server={server}
                    />
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-muted">In no factory.</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && adding && (
        <AddDialog
          entry={adding}
          factories={data.factories}
          onClose={() => setAdding(null)}
        />
      )}
    </section>
  );
}

/** One factory's copy of a Connector: health, usage and Test (#243). */
function HubUse({ slug, server }: { slug: string; server: Server }) {
  const test = useConnectorTest(slug, server.name);
  const u = server.usage;
  return (
    <li className="hub-use" data-testid={`hub-${slug}-${server.name}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          className="font-semibold"
          to="/f/$slug/connectors"
          params={{ slug }}
        >
          # {slug}
        </Link>
        <span className="text-caption text-muted">
          {STATUS[server.status]}
          {!server.conversation && " · agents only"}
          {server.missingSecrets.length > 0 && " · secret missing"}
          {server.unverified && " · unverified"}
        </span>
        <span className="ml-auto text-caption text-muted tabular-nums">
          {u.calls} {u.calls === 1 ? "call" : "calls"} in 7 days
          {u.errors > 0 && (
            <span className="text-bad"> · {u.errors} failed</span>
          )}
        </span>
        <button
          type="button"
          className="ghost"
          disabled={test.isPending || server.missingSecrets.length > 0}
          onClick={() => test.mutate()}
        >
          {test.isPending ? "Testing…" : "Test"}
        </button>
      </div>
      <HealthLine server={server} />
      {test.error && <p className="form-error">{test.error.message}</p>}
    </li>
  );
}

function uses(
  factories: Factory[],
  match: (server: Factory["servers"][number]) => boolean,
) {
  return factories.flatMap((factory) =>
    factory.servers.filter(match).map((server) => ({ factory, server })),
  );
}

function AddDialog({
  entry,
  factories,
  onClose,
}: {
  entry: Entry;
  factories: Factory[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const has = (f: Factory) => f.servers.some((s) => s.catalog === entry.id);
  const [picked, setPicked] = useState(
    new Set(factories.filter((f) => f.editable && !has(f)).map((f) => f.slug)),
  );
  const [tools, setTools] = useState(new Set(entry.tools));
  const [scope, setScope] = useState<Scope>("conversation");
  const [hosts, setHosts] = useState("");
  const save = useMutation({
    mutationFn: () =>
      saveHomeConnector(entry.id, {
        factories: [...picked],
        catalog: entry.id,
        tools: [...tools],
        ...scopeKeys(scope),
        ...("command" in entry.server && {
          egress: [...new Set([...entry.hosts, ...listOf(hosts)])],
        }),
      }),
    onSuccess: ({ results }) => {
      void client.invalidateQueries({ queryKey: ["connectors"] });
      void client.invalidateQueries({ queryKey: ["definition"] });
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) onClose();
      toast(
        failed.length
          ? {
              title: `Not added to ${failed.map((r) => r.slug).join(", ")}`,
              description: failed.map((r) => `${r.slug}: ${r.error}`).join(" "),
              tone: "bad",
            }
          : {
              title: `${entry.title} added`,
              description:
                "Each factory waits for your approval on its Connectors tab.",
              tone: "ok",
            },
      );
    },
  });
  return (
    <Modal title={`Add ${entry.title}`} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <fieldset className="grid gap-1">
          <legend className="font-semibold">Factories</legend>
          {factories.map((f) => (
            <label key={f.slug} className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={!f.editable || has(f)}
                checked={picked.has(f.slug)}
                onChange={(event) => {
                  const next = new Set(picked);
                  if (event.target.checked) next.add(f.slug);
                  else next.delete(f.slug);
                  setPicked(next);
                }}
              />
              {f.slug}
              {has(f) ? (
                <span className="text-caption text-muted">has it</span>
              ) : (
                !f.editable && (
                  <span className="text-caption text-muted">
                    definition in its repository
                  </span>
                )
              )}
            </label>
          ))}
        </fieldset>
        <p className="text-meta text-muted">
          Needs {entry.secrets.map((s) => s.name).join(", ")} in the secrets
          file. {entry.note}
        </p>
        <ToolPicker tools={entry.tools} picked={tools} onChange={setTools} />
        {"command" in entry.server && (
          <label className="grid gap-1">
            <span className="font-semibold">More hosts it reaches</span>
            <input
              value={hosts}
              onChange={(event) => setHosts(event.target.value)}
              placeholder="db.internal.example.com"
            />
          </label>
        )}
        <ScopePicker scope={scope} onChange={setScope} />
        {save.error && (
          <p role="alert" className="form-error">
            {save.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={save.isPending || picked.size === 0}
          >
            {save.isPending
              ? "Saving…"
              : `Add to ${picked.size} ${picked.size === 1 ? "factory" : "factories"}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}
