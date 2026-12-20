import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { useToast } from "../app/toast";
import {
  type ConnectorPut,
  connectorsQuery,
  decideReach,
  definitionQuery,
  removeConnector,
  saveConnector,
} from "../lib/api";
import { relativeTime } from "../lib/format";
import { Icon } from "../ui/icons";

export const Route = createFileRoute("/f/$slug/connectors")({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(connectorsQuery(params.slug));
  },
  component: Connectors,
  staticData: { title: "Connectors" },
});

type Data = Awaited<
  ReturnType<NonNullable<ReturnType<typeof connectorsQuery>["queryFn"]>>
>;
type Server = Data["servers"][number];
type Entry = Data["catalog"][number];

/** Who gets a server: the Conversation, Work Item agents, or both (#188, Q1). */
type Scope = "conversation" | "both" | "agents";
const scopeOf = (s: { conversation: boolean; agents: boolean }): Scope =>
  s.conversation ? (s.agents ? "both" : "conversation") : "agents";
const scopeKeys = (scope: Scope) => ({
  conversation: scope !== "agents",
  agents: scope !== "conversation",
});
const SCOPES: { value: Scope; label: string }[] = [
  { value: "conversation", label: "Conversations only" },
  { value: "both", label: "Conversations and Work Item agents" },
  { value: "agents", label: "Work Item agents only" },
];

/** Hosts or tools typed one per line or comma-separated. */
const listOf = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** `KEY=value` lines, for a custom server's env or headers. */
const pairsOf = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("="))
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );

function Connectors() {
  const { slug } = Route.useParams();
  const client = useQueryClient();
  const toast = useToast();
  const { data, isError, refetch } = useQuery(connectorsQuery(slug));
  const [adding, setAdding] = useState<Entry | "custom" | null>(null);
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
        <h1 className="text-page-title font-semibold">Connectors</h1>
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
                    Needs {entry.secrets.map((s) => s.name).join(", ")}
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
                <p className="font-semibold">Custom MCP server</p>
                <p className="text-meta text-muted">
                  Any server by command or URL, with its secrets by name.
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
        </div>
      )}
      {data && adding && (
        <ConnectorDialog
          slug={slug}
          revision={data.revision ?? ""}
          entry={adding === "custom" ? null : adding}
          taken={new Set(data.servers.map((s) => s.name))}
          onClose={() => setAdding(null)}
          onSaved={refresh}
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

function ConnectorCard({
  server,
  secretsFile,
  editable,
  onEdit,
  onRemove,
  removing,
}: {
  server: Server;
  secretsFile: string;
  editable: boolean;
  onEdit: () => void;
  onRemove: () => void;
  removing: boolean;
}) {
  const last = server.lastRead;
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
        {editable && (
          <span className="ml-auto flex gap-2">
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
          </span>
        )}
      </div>
      <p className="text-meta text-muted">
        {SCOPES.find((s) => s.value === scopeOf(server))?.label}
        {server.hosts.length > 0 && ` · reaches ${server.hosts.join(", ")}`}
      </p>
      {server.tools.length > 0 && (
        <ul className="tool-chips" aria-label={`${server.title} tools`}>
          {server.tools.map((tool) => (
            <li key={tool} className="tool-chip">
              {tool}
            </li>
          ))}
        </ul>
      )}
      {server.missingSecrets.length > 0 && (
        <p className="text-meta text-attn">
          Add {server.missingSecrets.join(", ")} to <code>{secretsFile}</code>{" "}
          (mode 600); Nakara never asks for the value.
        </p>
      )}
      {last && (
        <p className="text-meta text-muted">
          Last read {relativeTime(last.at)}:{" "}
          {last.error
            ? `could not read it (${last.error})`
            : `offered ${last.offered.length ? last.offered.join(", ") : "no tool"}`}
          {last.withheld.length > 0 &&
            `; withheld ${last.withheld.map((w) => `${w.tool} (${w.why})`).join(", ")}`}
        </p>
      )}
    </li>
  );
}

function ScopePicker({
  scope,
  onChange,
}: {
  scope: Scope;
  onChange: (scope: Scope) => void;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="font-semibold">Who reads it</legend>
      {SCOPES.map((option) => (
        <label key={option.value} className="flex items-center gap-2">
          <input
            type="radio"
            name="scope"
            checked={scope === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

function ToolPicker({
  tools,
  picked,
  onChange,
}: {
  tools: string[];
  picked: Set<string>;
  onChange: (picked: Set<string>) => void;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="font-semibold">Tools</legend>
      <p className="text-caption text-muted">
        A Conversation is offered only those its server marks read-only.
      </p>
      <div className="connector-tools">
        {tools.map((tool) => (
          <label key={tool} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={picked.has(tool)}
              onChange={(event) => {
                const next = new Set(picked);
                if (event.target.checked) next.add(tool);
                else next.delete(tool);
                onChange(next);
              }}
            />
            <code className="text-caption">{tool}</code>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <div className="modal-head">
            <Dialog.Title className="text-heading font-bold">
              {title}
            </Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              ✕
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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
  taken,
  onClose,
  onSaved,
}: {
  slug: string;
  revision: string;
  entry: Entry | null;
  taken: Set<string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(entry?.id ?? "");
  const [scope, setScope] = useState<Scope>("conversation");
  const [picked, setPicked] = useState(new Set(entry?.tools ?? []));
  const [hosts, setHosts] = useState("");
  // Custom servers only.
  const [kind, setKind] = useState<"url" | "command">("url");
  const [target, setTarget] = useState("");
  const [args, setArgs] = useState("");
  const [pairs, setPairs] = useState("");
  const [tools, setTools] = useState("");
  const save = useSave(slug, onSaved, onClose);
  const submit = () => {
    const extra = listOf(hosts);
    const json: ConnectorPut = entry
      ? {
          revision,
          catalog: entry.id,
          tools: [...picked],
          ...scopeKeys(scope),
          ...("command" in entry.server && {
            egress: [...new Set([...entry.hosts, ...extra])],
          }),
        }
      : {
          revision,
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
        };
    save.mutate({ name: name.trim(), json });
  };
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
            {entry.note && <p className="text-muted">{entry.note}</p>}
            <p className="font-semibold">Secrets, by name</p>
            <ul className="grid gap-1">
              {entry.secrets.map((secret) => (
                <li key={secret.name}>
                  <code>{secret.name}</code>: {secret.where}
                </li>
              ))}
            </ul>
            {!entry.checked && (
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
            </label>
          </>
        )}
        {entry && (
          <ToolPicker
            tools={entry.tools}
            picked={picked}
            onChange={setPicked}
          />
        )}
        {(!entry || "command" in entry.server) && (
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
    ...new Set([...(entry?.tools ?? []), ...server.tools, ...listOf(more)]),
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
