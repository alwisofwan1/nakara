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
            <label key={c.id} className="segmented-option">
              <input
                type="radio"
                name="mcp-client"
                className="segmented-input"
                checked={client === c.id}
                onChange={() => setClient(c.id)}
              />
              {c.label}
            </label>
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
  return (
    <form
      className="box-row grid gap-3"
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
      <div className="grid gap-1">
        <label htmlFor={`${id}-name`} className="field-label">
          Name
        </label>
        <input
          id={`${id}-name`}
          className="input"
          placeholder="Claude Code (laptop)"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="text-meta text-muted">
          Shown as "via {name.trim() || "…"}" on what the token does.
        </p>
      </div>
      <fieldset className="grid gap-1">
        <legend className="field-label">Scope</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={`${id}-scope`}
            checked={scope === "read"}
            onChange={() => setScope("read")}
          />
          <span>
            Read: status, Inbox, Work Items, Conversations and reports.
          </span>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={`${id}-scope`}
            checked={scope === "act"}
            onChange={() => setScope("act")}
          />
          <span>
            Act: also ask the Foreman, make Work Items, approve specs, answer
            questions, retry and stop. Never merges.
          </span>
        </label>
      </fieldset>
      {factories.length > 1 && (
        <fieldset className="grid gap-1">
          <legend className="field-label">Factories</legend>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
            />
            <span>Every factory, including ones added later</span>
          </label>
          {!all &&
            factories.map((f) => (
              <label key={f.slug} className="flex items-center gap-2 pl-6">
                <input
                  type="checkbox"
                  checked={picked.includes(f.slug)}
                  onChange={(e) =>
                    setPicked((current) =>
                      e.target.checked
                        ? [...current, f.slug]
                        : current.filter((s) => s !== f.slug),
                    )
                  }
                />
                <span>{f.name}</span>
              </label>
            ))}
        </fieldset>
      )}
      <div className="limit-row">
        <label htmlFor={`${id}-expiry`} className="field-label">
          Expires after
        </label>
        <select
          id={`${id}-expiry`}
          className="input w-auto"
          value={days === null ? "" : String(days)}
          onChange={(e) =>
            setDays(e.target.value === "" ? null : Number(e.target.value))
          }
        >
          {EXPIRY_DAYS.map((o) => (
            <option key={o.label} value={o.days === null ? "" : o.days}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {make.error && (
        <p className="form-error" role="alert">
          {make.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          className="primary"
          disabled={make.isPending || !name.trim() || noFactory}
        >
          Make token
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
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
      <div className="box-row grid gap-1">
        <p className="text-muted">
          Tokens let an MCP client such as Claude Code, Cursor or Codex use
          Nakara at <code className="break-all">{url}</code>. A token works only
          there, never on this page or its API.
        </p>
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
