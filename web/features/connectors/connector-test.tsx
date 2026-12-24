// A Connector's secrets and Test (#243, slice 1): a write-only field per
// secret, and what a Test found, in the Operator's words.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";

import { useToast } from "../../app/toast";
import {
  removeSecret,
  saveSecret,
  secretsQuery,
  signInConnector,
  signOutConnector,
  testConnector,
} from "../../lib/api";
import { relativeTime, timeOfDay } from "../../lib/format";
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
    onSettled: () =>
      void client.invalidateQueries({ queryKey: ["connectors", "home"] }),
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

const HEALTH_TONE = {
  ok: "ok",
  failing: "bad",
  untested: "idle",
  waiting: "idle",
} as const;

/** When, short: the time today, else the date. */
const sinceLabel = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString()
    ? timeOfDay(iso)
    : new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

/** A Connector's health, as a dot and a line (#243): "OK · read 12m ago", "Failing since 09:14: …". */
export function HealthLine({ server }: { server: Server }) {
  const read = server.lastRead;
  const text =
    server.health === "ok" && server.healthSince
      ? `OK · ${read?.test ? "tested" : "read"} ${relativeTime(server.healthSince)}`
      : server.health === "failing"
        ? `Failing since ${sinceLabel(server.healthSince ?? read?.at ?? "")}: ${read?.explain ?? read?.error ?? "it could not be read"}`
        : server.health === "waiting"
          ? "Waiting for approval"
          : "Untested: never read";
  return (
    <p
      className={`health-line health-${server.health}`}
      data-testid={`health-${server.name}`}
    >
      <span
        className={`status-dot status-dot-${HEALTH_TONE[server.health]}`}
        aria-hidden="true"
      />
      <span>{text}</span>
    </p>
  );
}

/** Calls in the last 7 days: by tool, errors, and the Conversations that made them (#243). */
export function UsageSummary({
  server,
  slug,
}: {
  server: Server;
  slug: string;
}) {
  const u = server.usage;
  if (!u.calls)
    return <p className="text-meta text-muted">No calls in the last 7 days.</p>;
  return (
    <div className="grid gap-1 text-meta" data-testid={`usage-${server.name}`}>
      <p>
        <span className="font-semibold">
          {u.calls} {u.calls === 1 ? "call" : "calls"}
        </span>
        <span className="text-muted"> in 7 days</span>
        {u.errors > 0 && (
          <span className="text-bad">
            {" "}
            · {u.errors} {u.errors === 1 ? "error" : "errors"}
          </span>
        )}
        {u.agentRuns > 0 && (
          <span className="text-muted">
            {" "}
            · {u.agentRuns} agent {u.agentRuns === 1 ? "run" : "runs"}
          </span>
        )}
      </p>
      <ul className="read-tools" aria-label={`${server.title} calls by tool`}>
        {u.byTool.map((t) => (
          <li key={t.tool} className="read-tool">
            <span className="font-mono">{t.tool}</span>
            <span className="read-tool-tag tabular-nums">
              {t.calls}
              {t.errors > 0 && (
                <span className="text-bad"> · {t.errors} failed</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {u.conversations.length > 0 && (
        <p className="text-muted">
          Used in{" "}
          {u.conversations.map((c, i) => (
            <span key={c.id}>
              {i > 0 && ", "}
              <Link
                to="/f/$slug/threads"
                params={{ slug }}
                search={{ conversation: c.id }}
              >
                c#{c.id}
              </Link>
            </span>
          ))}
          {u.conversationCount > u.conversations.length &&
            ` and ${u.conversationCount - u.conversations.length} more`}
        </p>
      )}
    </div>
  );
}

/**
 * A Connector signed in with OAuth (#243, slice 3): its token is a secret
 * Nakara fills and renews, so the card offers Sign in and Sign out instead of
 * a paste field. Sign-in leaves the page for the vendor's consent and comes
 * back to this tab.
 */
export function OAuthField({ slug, server }: { slug: string; server: Server }) {
  const client = useQueryClient();
  const toast = useToast();
  const oauth = server.oauth;
  const signIn = useMutation({
    mutationFn: () => signInConnector(slug, server.name),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const signOut = useMutation({
    mutationFn: () => signOutConnector(slug, server.name),
    onSuccess: ({ revoked }) => {
      for (const queryKey of [["connectors"], ["secrets"], ["status"]])
        void client.invalidateQueries({ queryKey });
      toast({
        title: `Signed out of ${server.title}.`,
        description: revoked
          ? "The vendor revoked its tokens."
          : "Its tokens are gone from the secrets file; the vendor offers no way to revoke them, so they lapse on their own.",
        tone: "ok",
      });
    },
  });
  const pending = signIn.isPending || signOut.isPending;
  const error = signIn.error ?? signOut.error;
  return (
    <div className="secret-field" data-testid={`oauth-${server.name}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">Sign-in</span>
        {oauth?.problem ? (
          <span className="text-caption text-bad">
            Sign in again: {oauth.problem}
          </span>
        ) : oauth?.signedIn ? (
          <span className="text-caption text-ok">
            Signed in
            {oauth.signedInAt && ` ${relativeTime(oauth.signedInAt)}`}
            {oauth.expiresAt &&
              ` · renews on its own before ${timeOfDay(oauth.expiresAt)}`}
          </span>
        ) : (
          <span className="text-caption text-attn">Not signed in</span>
        )}
        <span className="ml-auto flex gap-2">
          {oauth?.signedIn && (
            <button
              type="button"
              className="ghost"
              disabled={pending}
              onClick={() => signOut.mutate()}
            >
              {signOut.isPending ? "Signing out…" : "Sign out"}
            </button>
          )}
          <button
            type="button"
            className={oauth?.signedIn && !oauth.problem ? "ghost" : "primary"}
            disabled={pending}
            onClick={() => signIn.mutate()}
          >
            {signIn.isPending
              ? "Opening…"
              : oauth?.signedIn && !oauth.problem
                ? "Sign in again"
                : `Sign in with ${server.title}`}
          </button>
        </span>
      </div>
      {error && <p className="form-error">{error.message}</p>}
    </div>
  );
}
