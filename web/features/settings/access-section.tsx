import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useToast } from "../../app/toast";
import { factories, serverUrl } from "../../app/runtime";
import {
  accessTokensQuery,
  createAccessToken,
  revokeAccessToken,
} from "../../lib/api";
import { relativeTime } from "../../lib/format";
import {
  EXPIRY_DAYS,
  expiresAt,
  MCP_CLIENTS,
  type McpClient,
  mcpSnippet,
} from "./access-snippets";

type Made = Awaited<ReturnType<typeof createAccessToken>>;
type Token = Made["token"];

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** /mcp as clients reach it: publicUrl's, else the address this page came from. */
const useMcpUrl = (fromServer: string | null | undefined) =>
  fromServer ?? `${window.location.origin}${serverUrl("/mcp")}`;

function CopyButton({ text, label }: { text: string; label: string }) {
  const toast = useToast();
  return (
    <button
      type="button"
      className="text-meta text-accent"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        toast({ title: `${label} copied`, tone: "ok" });
      }}
    >
      Copy
    </button>
  );
}

/** A new token's value, shown this once, and the snippet for each client. */
function NewTokenValue({
  made,
  url,
  onDone,
}: {
  made: Made;
  url: string;
  onDone: () => void;
}) {
  const [client, setClient] = useState<McpClient>("claude-code");
  const snippet = mcpSnippet(client, url, made.value);
  const hint = MCP_CLIENTS.find((c) => c.id === client)?.hint;
  return (
    <div className="box-row grid gap-3" data-testid="access-token-value">
      <p className="font-medium">
        {made.token.name} is ready. Copy its value now: Nakara does not show it
        again.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 rounded-control bg-soft px-2 py-1 break-all">
          {made.value}
        </code>
        <CopyButton text={made.value} label="Token" />
      </div>
      <div className="grid gap-2">
        <fieldset className="segmented justify-self-start">
          <legend className="sr-only">MCP client</legend>
          {MCP_CLIENTS.map((c) => (
            <button
              key={c.id}
              type="button"
              className="segmented-option"
              aria-pressed={client === c.id}
              onClick={() => setClient(c.id)}
            >
              {c.label}
            </button>
          ))}
        </fieldset>
        <div className="flex items-center justify-between gap-2">
          <p className="text-meta text-muted">{hint}</p>
          <CopyButton text={snippet} label="Snippet" />
        </div>
        <pre
          className="min-w-0 rounded-control bg-soft p-3 text-meta break-all whitespace-pre-wrap"
          data-testid="access-token-snippet"
        >
          {snippet}
        </pre>
      </div>
      <button
        type="button"
        className="ghost justify-self-start"
        onClick={onDone}
      >
        Done
      </button>
    </div>
  );
}

const SCOPES = [
  {
    scope: "read",
    label: "Read",
    hint: "Status, Inbox, Work Items, Conversations and reports.",
  },
  {
    scope: "act",
    label: "Act",
    hint: "Read, plus ask the Foreman, make Work Items, approve specs, answer questions, retry and stop. Never merges.",
  },
] as const;

/** New token: a name, a scope, the factories it reaches and an expiry. */
function NewTokenForm({
  onMade,
  onCancel,
}: {
  onMade: (made: Made) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "act">("read");
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [days, setDays] = useState<number | null>(90);
  const make = useMutation({
    mutationFn: createAccessToken,
    onSuccess: (made) => {
      void client.invalidateQueries({ queryKey: accessTokensQuery.queryKey });
      void client.invalidateQueries({ queryKey: ["status"] });
      onMade(made);
    },
  });
  const noFactory = !all && picked.length === 0;
  const scopeHint = SCOPES.find((s) => s.scope === scope)?.hint;
  return (
    <form
      className="bg-soft/40"
      aria-label="New token"
      onSubmit={(event) => {
        event.preventDefault();
        make.mutate({
          name: name.trim(),
          scope,
          factories: all ? undefined : picked,
          expiresAt: expiresAt(days),
        });
      }}
    >
      <div className="box-row limit-row">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <label htmlFor={`${id}-name`} className="field-label">
            Name
          </label>
          <span className="field-hint">
            Shown as "via {name.trim() || "…"}" on what the token does.
          </span>
        </div>
        <input
          id={`${id}-name`}
          className="input w-full max-w-64"
          placeholder="Claude Code (laptop)"
          maxLength={80}
          // biome-ignore lint/a11y/noAutofocus: the form opens on New token, to type its name.
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="box-row limit-row">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span id={`${id}-scope`} className="field-label">
            Scope
          </span>
          <span className="field-hint">{scopeHint}</span>
        </div>
        <fieldset className="segmented" aria-labelledby={`${id}-scope`}>
          {SCOPES.map((option) => (
            <button
              key={option.scope}
              type="button"
              className="segmented-option"
              aria-pressed={scope === option.scope}
              onClick={() => setScope(option.scope)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>
      {factories.length > 1 && (
        <div className="box-row grid gap-2">
          <label className="switch-field">
            <span className="grid min-w-0 gap-0.5">
              <span className="field-label">Every factory</span>
              <span className="field-hint">
                {all
                  ? "Including factories added later."
                  : "Only the factories picked below."}
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="automation-switch"
              aria-checked={all}
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
            />
          </label>
          {!all && (
            <fieldset className="flex flex-wrap gap-1.5">
              <legend className="sr-only">Factories</legend>
              {factories.map((f) => {
                const on = picked.includes(f.slug);
                return (
                  <button
                    key={f.slug}
                    type="button"
                    className="filter-pill"
                    aria-pressed={on}
                    onClick={() =>
                      setPicked((current) =>
                        on
                          ? current.filter((s) => s !== f.slug)
                          : [...current, f.slug],
                      )
                    }
                  >
                    # {f.slug}
                  </button>
                );
              })}
            </fieldset>
          )}
        </div>
      )}
      <div className="box-row limit-row">
        <span id={`${id}-expiry`} className="field-label">
          Expires after
        </span>
        <fieldset className="segmented" aria-labelledby={`${id}-expiry`}>
          {EXPIRY_DAYS.map((o) => (
            <button
              key={o.label}
              type="button"
              className="segmented-option"
              aria-pressed={days === o.days}
              onClick={() => setDays(o.days)}
            >
              {o.label}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="box-row flex-wrap items-center justify-end">
        {make.error && (
          <p className="form-error mr-auto" role="alert">
            {make.error.message}
          </p>
        )}
        {noFactory && (
          <p className="mr-auto text-muted">Pick at least one factory.</p>
        )}
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="primary"
          disabled={make.isPending || !name.trim() || noFactory}
        >
          {make.isPending ? "Making…" : "Make token"}
        </button>
      </div>
    </form>
  );
}

function TokenRow({ token }: { token: Token }) {
  const client = useQueryClient();
  const toast = useToast();
  const revoke = useMutation({
    mutationFn: () => revokeAccessToken(token.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: accessTokensQuery.queryKey });
      void client.invalidateQueries({ queryKey: ["status"] });
      toast({ title: `${token.name} revoked`, tone: "ok" });
    },
  });
  const expired =
    token.expiresAt !== null && token.expiresAt <= new Date().toISOString();
  const gone = Boolean(token.revokedAt) || expired;
  return (
    <li
      className="box-row grid gap-1"
      data-testid={`access-token-${token.id}`}
      aria-disabled={gone}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className={`font-semibold ${gone ? "text-muted" : ""}`}>
            {token.name}
          </span>
          <span className="chip border border-line">{token.scope}</span>
          {token.revokedAt ? (
            <span className="chip bg-bad-soft text-bad">Revoked</span>
          ) : expired ? (
            <span className="chip bg-bad-soft text-bad">Expired</span>
          ) : null}
        </div>
        {!gone && (
          <button
            type="button"
            className="ghost text-bad"
            disabled={revoke.isPending}
            onClick={() => {
              if (
                window.confirm(
                  `Revoke ${token.name}? Its next call on /mcp is refused.`,
                )
              )
                revoke.mutate();
            }}
          >
            Revoke
          </button>
        )}
      </div>
      <p className="text-meta text-muted">
        {token.factories ? token.factories.join(", ") : "Every factory"} · Made{" "}
        {day(token.createdAt)} ·{" "}
        {token.lastUsedAt
          ? `Last used ${relativeTime(token.lastUsedAt)}${token.lastClient ? ` by ${token.lastClient}` : ""}`
          : "Never used"}{" "}
        ·{" "}
        {token.revokedAt
          ? `Revoked ${day(token.revokedAt)}`
          : token.expiresAt
            ? `${expired ? "Expired" : "Expires"} ${day(token.expiresAt)}`
            : "Never expires"}
      </p>
      {revoke.error && (
        <p className="form-error" role="alert">
          {revoke.error.message}
        </p>
      )}
    </li>
  );
}

/** Settings → Access: the Access Tokens MCP clients use on /mcp (#242). */
export function AccessSection() {
  const { data, isError, error } = useQuery(accessTokensQuery);
  const url = useMcpUrl(data?.mcpUrl);
  const [mode, setMode] = useState<"list" | "form">("list");
  const [made, setMade] = useState<Made | null>(null);
  // Live tokens first, newest first; revoked and expired ones after.
  const now = new Date().toISOString();
  const live = (t: Token) =>
    !t.revokedAt && (t.expiresAt === null || t.expiresAt > now);
  const tokens = [...(data?.tokens ?? [])].sort(
    (a, b) => Number(live(b)) - Number(live(a)) || b.id - a.id,
  );
  return (
    <section className="box" aria-labelledby="settings-access">
      <div className="box-row flex flex-wrap items-center justify-between gap-2">
        <h2 id="settings-access" className="font-semibold">
          Access
        </h2>
        {mode === "list" && !made && (
          <button
            type="button"
            className="primary"
            onClick={() => setMode("form")}
          >
            New token
          </button>
        )}
      </div>
      <div className="box-row grid gap-2">
        <p className="text-muted">
          Tokens let an MCP client such as Claude Code, Cursor or Codex use
          Nakara. A token works only on the MCP URL, never on this page or its
          API.
        </p>
        <div className="flex min-w-0 items-center gap-2">
          <span className="field-label shrink-0">MCP URL</span>
          <code className="min-w-0 truncate rounded-control bg-soft px-2 py-0.5">
            {url}
          </code>
          <CopyButton text={url} label="URL" />
        </div>
      </div>
      {mode === "form" && (
        <NewTokenForm
          onMade={(token) => {
            setMade(token);
            setMode("list");
          }}
          onCancel={() => setMode("list")}
        />
      )}
      {made && (
        <NewTokenValue made={made} url={url} onDone={() => setMade(null)} />
      )}
      {isError && (
        <p className="box-row form-error" role="alert">
          {error.message}
        </p>
      )}
      {!data && !isError && <div className="box-row text-muted">Loading…</div>}
      {data && tokens.length === 0 && mode === "list" && (
        <p className="box-row text-muted">No tokens yet.</p>
      )}
      {tokens.length > 0 && (
        <ul aria-label="Access tokens">
          {tokens.map((token) => (
            <TokenRow key={token.id} token={token} />
          ))}
        </ul>
      )}
    </section>
  );
}
