// A Connector's secrets and Test (#243, slice 1): a write-only field per
// secret, and what a Test found, in the Operator's words.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useToast } from "../../app/toast";
import {
  removeSecret,
  saveSecret,
  secretsQuery,
  testConnector,
} from "../../lib/api";
import { relativeTime } from "../../lib/format";
import type { Server } from "./connector-form";

export type Read = NonNullable<Server["lastRead"]>;

const seconds = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

/** When each secret was set through Nakara, by name. */
export function useSecretTimes() {
  const { data } = useQuery(secretsQuery);
  return new Map(data?.secrets.map((s) => [s.name, s]) ?? []);
}

/**
 * One secret by name: "set" with when, or a write-only field. The value
 * leaves the page only to be written to the secrets file.
 */
export function SecretField({
  name,
  set,
  where,
  onSaved,
}: {
  name: string;
  set: boolean;
  /** Where to find the value, from the catalog. */
  where?: string;
  onSaved?: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const toast = useToast();
  const times = useSecretTimes();
  const [replacing, setReplacing] = useState(false);
  const [value, setValue] = useState("");
  const save = useMutation({
    mutationFn: () => saveSecret(name, value),
    onSuccess: () => {
      setValue("");
      setReplacing(false);
      void client.invalidateQueries({ queryKey: ["secrets"] });
      void client.invalidateQueries({ queryKey: ["connectors"] });
      toast({ title: `${name} saved`, tone: "ok" });
      onSaved?.();
    },
  });
  const setAt = times.get(name)?.setAt;
  return (
    <div className="secret-field" data-testid={`secret-${name}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label htmlFor={id} className="font-mono text-caption">
          {name}
        </label>
        {set && !replacing ? (
          <>
            <span className="text-caption text-ok">
              Set{setAt ? ` ${relativeTime(setAt)}` : ""}
            </span>
            <button
              type="button"
              className="ghost ml-auto text-caption"
              onClick={() => setReplacing(true)}
            >
              Replace
            </button>
          </>
        ) : (
          <span className="text-caption text-attn">
            {set ? "Replacing" : "Missing"}
          </span>
        )}
      </div>
      {(!set || replacing) && (
        // Not a form: the field also sits inside the add dialog's form.
        <div className="flex gap-2">
          <input
            id={id}
            type="password"
            className="input min-w-0 flex-1"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste the value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (value.trim()) save.mutate();
            }}
          />
          <button
            type="button"
            className="primary"
            onClick={() => save.mutate()}
            disabled={save.isPending || !value.trim()}
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
          {replacing && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setReplacing(false);
                setValue("");
              }}
            >
              Cancel
            </button>
          )}
        </div>
      )}
      {where && (!set || replacing) && (
        <p className="text-caption text-muted">{where}</p>
      )}
      {save.error && (
        <p role="alert" className="form-error">
          {save.error.message}
        </p>
      )}
    </div>
  );
}

/** Runs a saved Connector's Test; the result comes back as its last read. */
export function useConnectorTest(slug: string, name: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => testConnector(slug, name),
    onSuccess: (result) =>
      client.setQueryData(
        ["connectors", slug],
        (current: { servers: Server[] } | undefined) =>
          current && {
            ...current,
            servers: current.servers.map((s) =>
              s.name === name ? { ...s, lastRead: result } : s,
            ),
          },
      ),
  });
}

/** What a read or Test found: the tools, read-only or not, offered or not; or why it failed. */
export function ReadResult({ read }: { read: Read }) {
  const when = read.test
    ? `Tested ${relativeTime(read.at)}${read.ms !== undefined ? ` · ${seconds(read.ms)}` : ""}`
    : `Read in a Conversation ${relativeTime(read.at)}`;
  if (read.error)
    return (
      <div className="read-result read-failed" role="status">
        <p>
          <span className="font-semibold text-bad">Failed</span>
          <span className="text-muted"> · {when}</span>
        </p>
        <p>{read.explain ?? "It could not be read."}</p>
        <details className="text-caption text-muted">
          <summary>Details</summary>
          <pre className="break-all whitespace-pre-wrap">{read.error}</pre>
        </details>
      </div>
    );
  const offered = new Set(read.offered);
  const withheld = new Map(read.withheld.map((w) => [w.tool, w.why]));
  const served = read.served ?? [
    ...read.offered.map((tool) => ({ tool, readOnly: true })),
    ...read.withheld
      .filter((w) => w.why === "not read-only")
      .map((w) => ({ tool: w.tool, readOnly: false })),
  ];
  const notServed = read.withheld.filter((w) => w.why === "not served");
  return (
    <div className="read-result" role="status">
      <p>
        <span className="font-semibold text-ok">OK</span>
        <span className="text-muted">
          {" "}
          · {when} · offers {offered.size} of {served.length}{" "}
          {served.length === 1 ? "tool" : "tools"}
        </span>
      </p>
      {served.length > 0 && (
        <ul className="read-tools" aria-label="Tools it serves">
          {served.map(({ tool, readOnly }) => {
            const state = offered.has(tool)
              ? "offered"
              : !readOnly
                ? "unsafe"
                : "unlisted";
            return (
              <li
                key={tool}
                className={`read-tool read-tool-${state}`}
                title={
                  state === "offered"
                    ? "Read-only; offered to Conversations"
                    : state === "unsafe"
                      ? withheld.has(tool)
                        ? "Not marked read-only by its server; withheld"
                        : "Not marked read-only by its server"
                      : "Read-only, but not listed for this Connector"
                }
              >
                <span className="font-mono">{tool}</span>
                <span className="read-tool-tag">
                  {state === "offered"
                    ? "offered"
                    : state === "unsafe"
                      ? "not read-only"
                      : "not listed"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {notServed.length > 0 && (
        <p className="text-caption text-attn">
          Listed but not served: {notServed.map((w) => w.tool).join(", ")}
        </p>
      )}
    </div>
  );
}

/** The secrets file's names nothing refers to any more, each with Remove. */
export function UnusedSecrets() {
  const { data } = useQuery(secretsQuery);
  const client = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: removeSecret,
    onSuccess: (_, name) => {
      void client.invalidateQueries({ queryKey: ["secrets"] });
      toast({ title: `${name} removed`, tone: "ok" });
    },
    onError: (error) =>
      toast({ title: "Not removed", description: error.message, tone: "bad" }),
  });
  const unused = data?.secrets.filter((s) => s.set && !s.usedBy.length) ?? [];
  if (!unused.length) return null;
  return (
    <section aria-labelledby="secrets-unused" className="grid gap-2">
      <h2 id="secrets-unused" className="text-heading font-semibold">
        Unused secrets
      </h2>
      <p className="text-muted">
        In {data?.file} but used by no server or agent in any factory.
      </p>
      <ul className="box">
        {unused.map((s) => (
          <li key={s.name} className="box-row items-center justify-between">
            <span className="font-mono">{s.name}</span>
            <button
              type="button"
              className="ghost danger"
              disabled={remove.isPending && remove.variables === s.name}
              onClick={() => remove.mutate(s.name)}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
