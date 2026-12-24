// Browse the MCP Registry (#243, slice 4): search by name, see who published
// each entry and how it runs, and pick one to fill the add form, pinned to
// its version. Nakara checks none of it, and says so.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { searchMcpRegistry } from "../../lib/api";
import { Modal } from "./connector-form";

type RegistryEntryDto = Awaited<
  ReturnType<typeof searchMcpRegistry>
>["entries"][number];
type RegistryOption = RegistryEntryDto["options"][number];

/** What the add form starts from: a Registry option or a pasted config. */
export interface Prefill {
  name: string;
  server: RegistryOption["server"];
  /** Where to get each secret, by name, when the source says. */
  secrets: { name: string; where: string }[];
  hosts: string[];
  origin: "registry" | "pasted";
  /** Shown above the form: where this came from. */
  source: string;
}

const connectorName = (entry: RegistryEntryDto) =>
  (entry.name.split("/").pop() ?? entry.name)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 40) || "server";

export function RegistryBrowser({
  onPick,
  onClose,
}: {
  onPick: (prefill: Prefill) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const search = useQuery({
    queryKey: ["mcp-registry", q],
    queryFn: () => searchMcpRegistry(q),
    enabled: q.length >= 2,
    staleTime: 10 * 60_000,
  });
  const entries = search.data?.entries ?? [];
  return (
    <Modal title="Browse the MCP Registry" onClose={onClose}>
      <div className="grid gap-4">
        <p className="text-meta text-muted">
          Servers published to registry.modelcontextprotocol.io. Nakara has
          checked none of them: read who publishes one before you add it. A
          server added from here is marked unverified until it passes a Test.
        </p>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setQ(draft.trim());
          }}
        >
          <input
            className="min-w-0 flex-1"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search by name, e.g. sentry"
            aria-label="Search the MCP Registry"
            minLength={2}
            maxLength={100}
            // biome-ignore lint/a11y/noAutofocus: the dialog opens to search.
            autoFocus
          />
          <button type="submit" className="primary">
            Search
          </button>
        </form>
        {search.isFetching && (
          <p className="text-meta text-muted" role="status">
            Searching…
          </p>
        )}
        {search.error && <p className="form-error">{search.error.message}</p>}
        {search.data && entries.length === 0 && (
          <p className="text-meta text-muted">Nothing matches “{q}”.</p>
        )}
        {entries.length > 0 && (
          <ul className="registry-results" aria-label="Registry results">
            {entries.map((entry) => (
              <li key={entry.name} className="registry-entry">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold">{entry.title}</span>
                  <span className="font-mono text-caption text-muted">
                    {entry.name}@{entry.version}
                  </span>
                </div>
                {entry.description && (
                  <p className="text-meta text-muted">{entry.description}</p>
                )}
                <p className="text-caption text-muted">
                  Published by {entry.publisher}
                  {entry.repository && (
                    <>
                      {" · "}
                      <a
                        href={entry.repository}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Source
                      </a>
                    </>
                  )}
                  {entry.unsupported.length > 0 &&
                    ` · Nakara cannot run: ${entry.unsupported.join(", ")}`}
                </p>
                {entry.options.length === 0 ? (
                  <p className="text-caption text-attn">
                    No way to run it that Nakara supports.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {entry.options.map((option) => (
                      <button
                        key={option.label}
                        type="button"
                        className="ghost"
                        title={
                          option.secrets.length
                            ? `Needs ${option.secrets.map((s) => s.name).join(", ")}`
                            : "Needs no secret it declares"
                        }
                        onClick={() =>
                          onPick({
                            name: connectorName(entry),
                            server: option.server,
                            secrets: option.secrets,
                            hosts: option.hosts,
                            origin: "registry",
                            source: `${entry.name}@${entry.version} from the MCP Registry, ${option.label}`,
                          })
                        }
                      >
                        Add · {option.label}
                        {option.secrets.length > 0 &&
                          ` · ${option.secrets.length} secret${option.secrets.length > 1 ? "s" : ""}`}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
