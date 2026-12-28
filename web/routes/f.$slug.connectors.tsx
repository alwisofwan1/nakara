import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useToast } from "../app/toast";
import {
  type ConnectorPut,
  connectorsQuery,
  decideReach,
  definitionQuery,
  removeConnector,
  saveConnector,
  saveSecret,
  testConnectorDraft,
} from "../lib/api";
import { Icon } from "../ui/icons";
import {
  type Entry,
  listOf,
  Modal,
  pairsOf,
  type Scope,
  SCOPES,
  ScopePicker,
  type Server,
  scopeKeys,
  scopeOf,
  ToolPicker,
} from "../features/connectors/connector-form";
import {
  type Read,
  HealthLine,
  OAuthField,
  ReadResult,
  SecretField,
  UnusedSecrets,
  useConnectorTest,
  UsageSummary,
  useSecretTimes,
} from "../features/connectors/connector-test";
import { parseMcpConfig } from "../features/connectors/paste-config";
import {
  type Prefill,
  RegistryBrowser,
} from "../features/connectors/registry-browser";

export const Route = createFileRoute("/f/$slug/connectors")({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(connectorsQuery(params.slug));
  },
  component: Connectors,
  staticData: { title: "Connectors" },
});

function Connectors() {
  const { slug } = Route.useParams();
  const client = useQueryClient();
  const toast = useToast();
  const { data, isError, refetch } = useQuery(connectorsQuery(slug));
  const [adding, setAdding] = useState<Entry | "custom" | Prefill | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [editing, setEditing] = useState<Server | null>(null);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["connectors", slug] });
    void client.invalidateQueries({ queryKey: definitionQuery(slug).queryKey });
  };
  const decide = useMutation({
    mutationFn: (approve: boolean) => decideReach(slug, approve),
    onSuccess: (_, approve) => {
      refresh();
      toast(
        approve
          ? {
              title: "Approved",
              description: "The next Conversation reads through it.",
              tone: "ok",
            }
          : {
              title: "Rejected",
              description: "The previous definition keeps running.",
              tone: "bad",
            },
      );
    },
    onError: (error) =>
      toast({ title: "Not decided", description: error.message, tone: "bad" }),
  });
  const remove = useMutation({
    mutationFn: (name: string) =>
      removeConnector(slug, name, data?.revision ?? ""),
    onSuccess: (_, name) => {
      refresh();
      toast({ title: `${name} removed`, tone: "ok" });
    },
    onError: (error) =>
      toast({ title: "Not removed", description: error.message, tone: "bad" }),
  });
  const connectors = data?.servers.filter((s) => s.conversation) ?? [];
  const others = data?.servers.filter((s) => !s.conversation) ?? [];
  const added = new Set(data?.servers.map((s) => s.catalog ?? s.name));
  return (
    <section className="connectors">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="page-name text-page-title font-semibold">Connectors</h1>
      </div>
      <p className="mb-6 text-muted">
        MCP servers the Foreman reads in a Conversation: only the tools each
        server marks read-only, from the Foreman's sandbox. Written to
        factory.yaml; what widens reach waits for your approval.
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
      {data && (
        <div className="grid gap-8">
          {data.pending && (
            <section
              className="banner attention grid gap-2"
              aria-label="Wider reach waits for approval"
            >
              <p className="font-semibold">
                factory.yaml lets this factory reach more than the running
                definition does. Nothing changes until you approve.
              </p>
              <ul className="grid gap-1">
                {data.pending.map((line) => (
                  <li key={line}>
                    <code>+ {line}</code>
                  </li>
                ))}
              </ul>
              {data.servers
                .filter((s) => s.status === "waiting")
                .map((s) => (
                  <PendingTest
                    key={`${s.name}-${data.revision}`}
                    slug={slug}
                    server={s}
                  />
                ))}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="primary"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate(true)}
                >
                  Approve and apply
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate(false)}
                >
                  Reject
                </button>
              </div>
            </section>
          )}
          {!data.editable && (
            <p className="banner">
              This factory's definition lives in its repository: add servers to
              its factory.yaml there. The catalog shows what to write.
            </p>
          )}
          {data.secretsProblem && (
            <p role="alert" className="banner bad">
              {data.secretsProblem}
            </p>
          )}
          <section aria-labelledby="connectors-in-use" className="grid gap-3">
            <h2 id="connectors-in-use" className="text-heading font-semibold">
              Read in Conversations
            </h2>
            {connectors.length === 0 && (
              <p className="text-muted">
                None yet. Add one from the catalog below.
              </p>
            )}
            <ul className="connector-list">
              {connectors.map((server) => (
                <ConnectorCard
                  key={server.name}
                  slug={slug}
                  server={server}
                  secretsFile={data.secretsFile}
                  editable={data.editable}
                  onEdit={() => setEditing(server)}
                  onRemove={() => remove.mutate(server.name)}
                  removing={
                    remove.isPending && remove.variables === server.name
                  }
                />
              ))}
            </ul>
          </section>
          {others.length > 0 && (
            <section aria-labelledby="connectors-agents" className="grid gap-3">
              <h2 id="connectors-agents" className="text-heading font-semibold">
                Work Item agents only
              </h2>
              <p className="text-muted">
                Agents use these; a Conversation does not, until you offer it.
              </p>
              <ul className="connector-list">
                {others.map((server) => (
                  <ConnectorCard
                    key={server.name}
                    slug={slug}
                    server={server}
                    secretsFile={data.secretsFile}
                    editable={data.editable}
                    onEdit={() => setEditing(server)}
                    onRemove={() => remove.mutate(server.name)}
                    removing={
                      remove.isPending && remove.variables === server.name
                    }
                  />
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="connectors-catalog" className="grid gap-3">
            <h2 id="connectors-catalog" className="text-heading font-semibold">
              Catalog
            </h2>
            <ul className="connector-catalog">
              {data.catalog.map((entry) => (
                <li key={entry.id} className="connector-entry">
                  <p className="font-semibold">{entry.title}</p>
                  <p className="text-meta text-muted">{entry.reads}</p>
                  <p className="text-caption text-muted">
                    {entry.oauth ? "Sign in, or needs " : "Needs "}
                    {entry.secrets.map((s) => s.name).join(", ")}
                  </p>
                  <div className="mt-auto flex items-center gap-2 pt-2">
                    <a
                      className="text-caption"
                      href={entry.docs}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Docs
                    </a>
                    <button
                      type="button"
                      className="ml-auto"
                      disabled={!data.editable || added.has(entry.id)}
                      onClick={() => setAdding(entry)}
                    >
                      {added.has(entry.id) ? "Added" : "Add"}
                    </button>
                  </div>
                </li>
              ))}
              <li className="connector-entry">
                <p className="font-semibold">From the MCP Registry</p>
                <p className="text-meta text-muted">
                  Search the public registry of MCP servers; pinned to a
                  version, unverified until it passes a Test.
                </p>
                <div className="mt-auto flex pt-2">
                  <button
                    type="button"
                    className="ml-auto"
                    disabled={!data.editable}
                    onClick={() => setBrowsing(true)}
                  >
                    Browse
                  </button>
                </div>
              </li>
              <li className="connector-entry">
                <p className="font-semibold">Custom MCP server</p>
                <p className="text-meta text-muted">
                  Any server by command or URL, with its secrets by name, or a
                  pasted Claude Desktop or Cursor config.
                </p>
                <div className="mt-auto flex pt-2">
                  <button
                    type="button"
                    className="ml-auto"
                    disabled={!data.editable}
                    onClick={() => setAdding("custom")}
                  >
                    Add
                  </button>
                </div>
              </li>
            </ul>
          </section>
          <UnusedSecrets />
        </div>
      )}
      {data && adding && (
        <ConnectorDialog
          slug={slug}
          revision={data.revision ?? ""}
          entry={adding === "custom" || "origin" in adding ? null : adding}
          prefill={adding !== "custom" && "origin" in adding ? adding : null}
          taken={new Set(data.servers.map((s) => s.name))}
          onClose={() => setAdding(null)}
          onSaved={refresh}
        />
      )}
      {browsing && (
        <RegistryBrowser
          onClose={() => setBrowsing(false)}
          onPick={(prefill) => {
            setBrowsing(false);
            setAdding(prefill);
          }}
        />
      )}
      {data && editing && (
        <EditDialog
          slug={slug}
          revision={data.revision ?? ""}
          server={editing}
          entry={data.catalog.find((e) => e.id === editing.catalog) ?? null}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
    </section>
  );
}

/** Runs a waiting Connector's Test once, to show beside Approve; it does not block approval (#243, Q2). */
function PendingTest({ slug, server }: { slug: string; server: Server }) {
  const test = useConnectorTest(slug, server.name);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (started || server.missingSecrets.length) return;
    setStarted(true);
    test.mutate();
  }, [started, server.missingSecrets.length, test]);
  return (
    <div className="grid gap-1">
      <p className="font-semibold">{server.title}</p>
      {server.missingSecrets.length > 0 ? (
        <p className="text-meta">
          {server.oauth && !server.oauth.signedIn
            ? `Not tested: not signed in. Sign in with ${server.title} on its card below.`
            : `Not tested: ${server.missingSecrets.join(", ")} missing. Paste it on its card below.`}
        </p>
      ) : test.isPending ? (
        <p className="text-meta text-muted" role="status">
          Testing in the Foreman's sandbox…
        </p>
      ) : test.data ? (
        <ReadResult read={test.data as Read} />
      ) : test.error ? (
        <p className="form-error">{test.error.message}</p>
      ) : null}
    </div>
  );
}

function ConnectorCard({
  slug,
  server,
  editable,
  onEdit,
  onRemove,
  removing,
}: {
  slug: string;
  server: Server;
  secretsFile: string;
  editable: boolean;
  onEdit: () => void;
  onRemove: () => void;
  removing: boolean;
}) {
  const last = server.lastRead;
  const test = useConnectorTest(slug, server.name);
  const missing = new Set(server.missingSecrets);
  return (
    <li className="connector-card">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="plug" className="size-icon-sm text-muted" />
        <span className="font-semibold">{server.title}</span>
        <code className="text-caption text-muted">{server.target}</code>
        <span
          className={`connector-status connector-${server.status.replace(" ", "-")}`}
        >
          {server.status === "applied"
            ? "Applied"
            : server.status === "waiting"
              ? "Waiting for approval"
              : "Not applied"}
        </span>
        {server.unverified && (
          <span
            className="connector-status connector-unverified"
            title="From the MCP Registry or a pasted config: Nakara has checked none of it. A Test that serves tools verifies it."
          >
            Unverified
          </span>
        )}
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            className="ghost"
            disabled={test.isPending || missing.size > 0}
            title={
              missing.size
                ? `Paste ${[...missing].join(", ")} first`
                : "Start it in the Foreman's sandbox and list its tools; no model runs"
            }
            onClick={() => test.mutate()}
          >
            {test.isPending ? "Testing…" : "Test"}
          </button>
          {editable && (
            <>
              <button type="button" className="ghost" onClick={onEdit}>
                Edit
              </button>
              <button
                type="button"
                className="ghost danger"
                disabled={removing}
                onClick={onRemove}
              >
                {removing ? "Removing…" : "Remove"}
              </button>
            </>
          )}
        </span>
      </div>
      <HealthLine server={server} />
      <p className="text-meta text-muted">
        {SCOPES.find((s) => s.value === scopeOf(server))?.label}
        {server.hosts.length > 0 && ` · reaches ${server.hosts.join(", ")}`}
      </p>
      {server.tools.length > 0 && !last?.served && (
        <ul className="tool-chips" aria-label={`${server.title} tools`}>
          {server.tools.map((tool) => (
            <li key={tool} className="tool-chip">
              {tool}
            </li>
          ))}
        </ul>
      )}
      {server.secrets.length > 0 && (
        <fieldset className="connector-secrets">
          <legend className="sr-only">{server.title} secrets</legend>
          {server.secrets.map((name) =>
            server.oauth && name.endsWith("_OAUTH_ACCESS") ? (
              <OAuthField key={name} slug={slug} server={server} />
            ) : (
              <SecretField
                key={name}
                name={name}
                set={!missing.has(name)}
                onSaved={() => {
                  // The last missing secret in: test at once (#243).
                  if (missing.size === 1 && missing.has(name)) test.mutate();
                }}
              />
            ),
          )}
        </fieldset>
      )}
      {test.isPending ? (
        <p className="text-meta text-muted" role="status">
          Testing in the Foreman's sandbox…
        </p>
      ) : test.error ? (
        <p className="form-error">{test.error.message}</p>
      ) : last && !last.error ? (
        <ReadResult read={last} />
      ) : (
        last?.error && (
          <details className="text-caption text-muted">
            <summary>Details of the last failure</summary>
            <pre className="break-all whitespace-pre-wrap">{last.error}</pre>
          </details>
        )
      )}
      <UsageSummary server={server} slug={slug} />
    </li>
  );
}

function useSave(slug: string, onSaved: () => void, onClose: () => void) {
  const toast = useToast();
  return useMutation({
    mutationFn: ({ name, json }: { name: string; json: ConnectorPut }) =>
      saveConnector(slug, name, json),
    onSuccess: (result, { name }) => {
      onSaved();
      onClose();
      toast(
        result.pending
          ? {
              title: `${name} saved`,
              description: "It waits for your approval on this page.",
              tone: "ok",
            }
          : { title: `${name} saved`, tone: "ok" },
      );
    },
  });
}

function ConnectorDialog({
  slug,
  revision,
  entry,
  prefill: start = null,
  taken,
  onClose,
  onSaved,
}: {
  slug: string;
  revision: string;
  entry: Entry | null;
  /** A Registry option or a pasted config to start from (#243, slice 4). */
  prefill?: Prefill | null;
  taken: Set<string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [prefill, setPrefill] = useState(start);
  const [name, setName] = useState(entry?.id ?? start?.name ?? "");
  const [scope, setScope] = useState<Scope>("conversation");
  const [picked, setPicked] = useState(
    new Set((entry?.oauth ? entry.oauth.tools : entry?.tools) ?? []),
  );
  const [hosts, setHosts] = useState(start?.hosts.join(", ") ?? "");
  // The vendor's hosted server, signed in with OAuth, where it offers one (#243).
  const [oauth, setOauth] = useState(entry?.oauth !== undefined);
  const switchSignIn = (next: boolean) => {
    setOauth(next);
    setPicked(new Set((next ? entry?.oauth?.tools : entry?.tools) ?? []));
  };
  // Custom servers only.
  const [kind, setKind] = useState<"url" | "command">(
    start && "command" in start.server ? "command" : "url",
  );
  const [target, setTarget] = useState(
    start
      ? "url" in start.server
        ? start.server.url
        : start.server.command
      : "",
  );
  const [args, setArgs] = useState(
    start && "args" in start.server ? start.server.args.join(" ") : "",
  );
  const [pairs, setPairs] = useState(start ? pairLines(start.server) : "");
  /** Fill the custom form from a Registry option or a pasted server. */
  const fill = (from: Prefill) => {
    setPrefill(from);
    setName(from.name);
    setKind("command" in from.server ? "command" : "url");
    setTarget("url" in from.server ? from.server.url : from.server.command);
    setArgs("args" in from.server ? from.server.args.join(" ") : "");
    setPairs(pairLines(from.server));
    setHosts(from.hosts.join(", "));
  };
  const [tools, setTools] = useState("");
  const save = useSave(slug, onSaved, onClose);
  /** The save body, without its revision: also what a Test drafts. */
  const draft = (): Omit<ConnectorPut, "revision"> => {
    const extra = listOf(hosts);
    return entry && oauth
      ? {
          catalog: entry.id,
          oauth: true,
          tools: [...picked],
          ...scopeKeys(scope),
        }
      : entry
        ? {
            catalog: entry.id,
            tools: [...picked],
            ...scopeKeys(scope),
            ...("command" in entry.server && {
              egress: [...new Set([...entry.hosts, ...extra])],
            }),
          }
        : {
            server:
              kind === "url"
                ? { url: target.trim(), headers: pairsOf(pairs) }
                : {
                    command: target.trim(),
                    args: listOf(args),
                    env: pairsOf(pairs),
                  },
            tools: listOf(tools),
            ...scopeKeys(scope),
            ...(extra.length > 0 && { egress: extra }),
            ...(prefill && { origin: prefill.origin }),
          };
  };
  const submit = () =>
    save.mutate({ name: name.trim(), json: { revision, ...draft() } });
  const times = useSecretTimes();
  // The secrets the draft refers to: the catalog's, or {{NAME}} in its pairs.
  const secretNames = entry
    ? oauth
      ? []
      : entry.secrets.map((s) => s.name)
    : [
        ...new Set(
          [...pairs.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? ""),
        ),
      ].filter(Boolean);
  const draftTest = useMutation({
    mutationFn: () =>
      testConnectorDraft(slug, { name: name.trim(), ...draft() }),
  });
  const nameTaken = taken.has(name.trim());
  return (
    <Modal
      title={entry ? `Add ${entry.title}` : "Add a custom MCP server"}
      onClose={onClose}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {entry && (
          <div className="grid gap-1 text-meta">
            <p>{entry.reads}</p>
            {entry.note && !oauth && <p className="text-muted">{entry.note}</p>}
            {!(oauth ? entry.oauth?.checked : entry.checked) && (
              <p className="text-muted">
                Its tool names come from the vendor's docs; a name it does not
                serve, or does not mark read-only, is withheld.
              </p>
            )}
          </div>
        )}
        <label className="grid gap-1">
          <span className="font-semibold">Name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            pattern="[a-z0-9][a-z0-9_\-]{0,39}"
            required
            autoComplete="off"
          />
          {nameTaken && (
            <span className="text-caption text-attn">
              factory.yaml has a server by this name; saving replaces it.
            </span>
          )}
        </label>
        {!entry && prefill && (
          <p className="text-caption text-muted">
            From {prefill.source}. Nakara has checked none of it: it stays
            marked unverified until it passes a Test.
          </p>
        )}
        {!entry && <PasteConfig onUse={fill} />}
        {!entry && (
          <>
            <fieldset className="flex gap-4">
              <legend className="font-semibold">Transport</legend>
              {(["url", "command"] as const).map((value) => (
                <label key={value} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="kind"
                    checked={kind === value}
                    onChange={() => setKind(value)}
                  />
                  {value === "url" ? "URL (HTTP)" : "Command (stdio)"}
                </label>
              ))}
            </fieldset>
            <label className="grid gap-1">
              <span className="font-semibold">
                {kind === "url" ? "URL" : "Command"}
              </span>
              <input
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                placeholder={
                  kind === "url" ? "https://mcp.example.com/mcp" : "npx"
                }
                required
              />
            </label>
            {kind === "command" && (
              <label className="grid gap-1">
                <span className="font-semibold">Arguments</span>
                <input
                  value={args}
                  onChange={(event) => setArgs(event.target.value)}
                  placeholder="-y some-mcp-server@1.2.3"
                />
              </label>
            )}
            <label className="grid gap-1">
              <span className="font-semibold">
                {kind === "url" ? "Headers" : "Environment"}, one KEY=value per
                line
              </span>
              <textarea
                rows={3}
                value={pairs}
                onChange={(event) => setPairs(event.target.value)}
                placeholder={
                  kind === "url"
                    ? "Authorization=Bearer {{EXAMPLE_TOKEN}}"
                    : "EXAMPLE_TOKEN={{EXAMPLE_TOKEN}}"
                }
              />
              <span className="text-caption text-muted">
                Write a secret as {"{{NAME}}"}; its value stays in the secrets
                file.
              </span>
            </label>
            <label className="grid gap-1">
              <span className="font-semibold">Tools</span>
              <input
                value={tools}
                onChange={(event) => setTools(event.target.value)}
                placeholder="search_issues, get_issue"
                required
              />
              {prefill && (
                <span className="text-caption text-muted">
                  The config does not list its tools: save its secrets, Test,
                  then use the read-only tools it serves.
                </span>
              )}
            </label>
          </>
        )}
        {entry?.oauth && (
          <div className="grid gap-1">
            <fieldset className="segmented justify-self-start">
              <legend className="sr-only">How it signs in</legend>
              <button
                type="button"
                className="segmented-option"
                aria-pressed={oauth}
                onClick={() => switchSignIn(true)}
              >
                Sign in with {entry.title}
              </button>
              <button
                type="button"
                className="segmented-option"
                aria-pressed={!oauth}
                onClick={() => switchSignIn(false)}
              >
                {entry.secrets[0]?.name ?? "Token"}
              </button>
            </fieldset>
            <span className="text-caption text-muted">
              {oauth
                ? `${entry.title}'s hosted server at ${URL.parse(entry.oauth.url)?.host}. Once added, sign in from its card: Nakara keeps the token in the secrets file and renews it.`
                : "Paste a token into the secrets file instead."}
            </span>
          </div>
        )}
        {entry && (
          <ToolPicker
            tools={(oauth ? entry.oauth?.tools : entry.tools) ?? []}
            picked={picked}
            onChange={setPicked}
          />
        )}
        {(!entry || (!oauth && "command" in entry.server)) && (
          <label className="grid gap-1">
            <span className="font-semibold">More hosts it reaches</span>
            <input
              value={hosts}
              onChange={(event) => setHosts(event.target.value)}
              placeholder="db.internal.example.com"
            />
            {entry && entry.hosts.length > 0 && (
              <span className="text-caption text-muted">
                Already: {entry.hosts.join(", ")}
              </span>
            )}
          </label>
        )}
        {secretNames.length > 0 && (
          <div className="grid gap-2">
            <span className="font-semibold">Secrets</span>
            <div className="connector-secrets">
              {secretNames.map((secret) => (
                <SecretField
                  key={secret}
                  name={secret}
                  set={times.get(secret)?.set ?? false}
                  where={
                    (entry?.secrets ?? prefill?.secrets)?.find(
                      (x) => x.name === secret,
                    )?.where || undefined
                  }
                />
              ))}
            </div>
            <span className="text-caption text-muted">
              Saved into the secrets file at once, never shown again.
            </span>
          </div>
        )}
        <ScopePicker scope={scope} onChange={setScope} />
        {save.error && (
          <p role="alert" className="form-error">
            {save.error.message}
          </p>
        )}
        {draftTest.isPending && (
          <p className="text-meta text-muted" role="status">
            Testing in the Foreman's sandbox…
          </p>
        )}
        {draftTest.data && !draftTest.isPending && (
          <ReadResult read={draftTest.data as Read} />
        )}
        {!entry && !draftTest.isPending && (
          <ToolsFromTest
            served={(draftTest.data as Read | undefined)?.served}
            onUse={(names) => setTools(names.join(", "))}
          />
        )}
        {draftTest.error && (
          <p role="alert" className="form-error">
            {draftTest.error.message}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="ghost mr-auto"
            disabled={
              draftTest.isPending ||
              !name.trim() ||
              (!entry && !target.trim()) ||
              oauth
            }
            title={
              oauth
                ? "Sign in from its card once it is added, then test it there"
                : "Start it in the Foreman's sandbox and list its tools, before saving; no model runs"
            }
            onClick={() => draftTest.mutate()}
          >
            {draftTest.isPending ? "Testing…" : "Test"}
          </button>
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save to factory.yaml"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditDialog({
  slug,
  revision,
  server,
  entry,
  onClose,
  onSaved,
}: {
  slug: string;
  revision: string;
  server: Server;
  entry: Entry | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [scope, setScope] = useState<Scope>(scopeOf(server));
  const [picked, setPicked] = useState(new Set(server.tools));
  const [more, setMore] = useState("");
  const save = useSave(slug, onSaved, onClose);
  const choices = [
    ...new Set([
      ...((server.oauth ? entry?.oauth?.tools : entry?.tools) ?? []),
      ...server.tools,
      ...listOf(more),
    ]),
  ];
  return (
    <Modal title={`Edit ${server.title}`} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({
            name: server.name,
            json: {
              revision,
              tools: choices.filter(
                (t) => picked.has(t) || listOf(more).includes(t),
              ),
              ...scopeKeys(scope),
            },
          });
        }}
      >
        <ScopePicker scope={scope} onChange={setScope} />
        <ToolPicker tools={choices} picked={picked} onChange={setPicked} />
        <label className="grid gap-1">
          <span className="font-semibold">Add tools</span>
          <input
            value={more}
            onChange={(event) => setMore(event.target.value)}
            placeholder="get_issue"
          />
        </label>
        {save.error && (
          <p role="alert" className="form-error">
            {save.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** env or headers as the form's KEY=value lines. */
function pairLines(server: Prefill["server"]): string {
  const pairs = "url" in server ? server.headers : server.env;
  return Object.entries(pairs)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

/**
 * Paste a Claude Desktop, Cursor or VS Code config (#243, slice 4). Using it
 * saves each literal secret to the secrets file first, then fills the form
 * with {{NAME}} in its place; the pasted text is cleared.
 */
function PasteConfig({ onUse }: { onUse: (prefill: Prefill) => void }) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [pick, setPick] = useState(0);
  let servers: ReturnType<typeof parseMcpConfig> = [];
  let problem: string | null = null;
  if (text.trim())
    try {
      servers = parseMcpConfig(text);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
  const chosen = servers[pick] ?? servers[0];
  const use = useMutation({
    mutationFn: async () => {
      if (!chosen) throw new Error(problem ?? "Paste a config first.");
      for (const [name, value] of Object.entries(chosen.secrets))
        await saveSecret(name, value);
      return chosen;
    },
    onSuccess: (server) => {
      void client.invalidateQueries({ queryKey: ["secrets"] });
      setText("");
      setPick(0);
      onUse({
        name: server.name,
        server: server.server,
        secrets: Object.keys(server.secrets).map((name) => ({
          name,
          where: "From the pasted config; saved in the secrets file.",
        })),
        hosts: [],
        origin: "pasted",
        source: `the pasted config's ${server.name}`,
      });
    },
  });
  const secretCount = Object.keys(chosen?.secrets ?? {}).length;
  return (
    <details className="paste-config">
      <summary className="font-semibold">Paste a config</summary>
      <div className="grid gap-2 pt-2">
        <textarea
          rows={5}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setPick(0);
          }}
          placeholder={
            '{ "mcpServers": { "linear": { "command": "npx", … } } }'
          }
          aria-label="A pasted MCP config"
          className="font-mono text-meta"
          spellCheck={false}
          autoComplete="off"
        />
        {problem && <p className="text-caption text-attn">{problem}</p>}
        {servers.length > 1 && (
          <label className="flex items-center gap-2 text-meta">
            Server
            <select
              value={pick}
              onChange={(event) => setPick(Number(event.target.value))}
            >
              {servers.map((server, i) => (
                <option key={server.name} value={i}>
                  {server.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-muted">
            {chosen
              ? secretCount > 0
                ? `${secretCount} literal secret${secretCount > 1 ? "s" : ""} go to the secrets file, never to factory.yaml.`
                : "No literal secret in it."
              : "Literal keys and tokens go to the secrets file, never to factory.yaml."}
          </span>
          <button
            type="button"
            className="ml-auto"
            disabled={!chosen || use.isPending}
            onClick={() => use.mutate()}
          >
            {use.isPending ? "Saving…" : "Use it"}
          </button>
        </div>
        {use.error && <p className="form-error">{use.error.message}</p>}
      </div>
    </details>
  );
}

/** After a draft Test: fill Tools with what the server marks read-only. */
function ToolsFromTest({
  served,
  onUse,
}: {
  served: { tool: string; readOnly: boolean }[] | undefined;
  onUse: (tools: string[]) => void;
}) {
  const reads = (served ?? []).filter((t) => t.readOnly).map((t) => t.tool);
  if (!served?.length) return null;
  return reads.length > 0 ? (
    <button
      type="button"
      className="ghost justify-self-start"
      onClick={() => onUse(reads)}
    >
      Use the {reads.length} read-only tool{reads.length > 1 ? "s" : ""} it
      serves
    </button>
  ) : (
    <p className="text-caption text-attn">
      It serves {served.length} tools and marks none read-only: a Conversation
      would get none.
    </p>
  );
}
