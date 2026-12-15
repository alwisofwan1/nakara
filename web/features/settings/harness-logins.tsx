import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import { useToast } from "../../app/toast";
import {
  cancelCodexLogin,
  cancelPiLogin,
  harnessLoginsQuery,
  startCodexLogin,
  startPiLogin,
  submitPiLoginCode,
} from "../../lib/api";

type Logins = Awaited<
  ReturnType<NonNullable<typeof harnessLoginsQuery.queryFn>>
>;
type CodexLogin = NonNullable<Logins[number]["login"]>;

export const HARNESS_NAME = {
  codex: "Codex",
  claude: "Claude",
  pi: "Pi",
} as const;

const RUNNING = new Set(["starting", "waiting"]);

/** The harness logins, polled while Codex's device login runs. */
export function useHarnessLogins() {
  return useQuery({
    ...harnessLoginsQuery,
    refetchInterval: (query) =>
      query.state.data?.some((l) => l.login && RUNNING.has(l.login.status))
        ? 2000
        : false,
  });
}

/** A login that just finished clears the Inbox card and the badge now: live events may not reach the page behind some proxies, the poll does. */
function useLoginDone(status: string) {
  const client = useQueryClient();
  const previous = useRef(status);
  useEffect(() => {
    if (status === "succeeded" && previous.current !== "succeeded")
      for (const key of ["inbox", "status"])
        void client.invalidateQueries({ queryKey: [key] });
    previous.current = status;
  }, [status, client]);
}

/**
 * Codex's device login: a button that starts it, then the link and code to
 * enter there, until codex reports the login done.
 */
export function CodexLoginPanel({ login }: { login: CodexLogin | null }) {
  const client = useQueryClient();
  const toast = useToast();
  const refresh = () =>
    client.invalidateQueries({ queryKey: harnessLoginsQuery.queryKey });
  const start = useMutation({
    mutationFn: startCodexLogin,
    onSettled: refresh,
  });
  const cancel = useMutation({
    mutationFn: cancelCodexLogin,
    onSettled: refresh,
    onSuccess: () => toast({ title: "Codex login cancelled", tone: "ok" }),
  });
  const status = login?.status ?? "idle";
  useLoginDone(status);
  if (status === "starting")
    return <p className="text-meta text-muted">Asking Codex for a code…</p>;
  if (status === "waiting" && login)
    return (
      <div className="grid gap-2" aria-live="polite">
        <ol className="grid gap-1 text-meta">
          <li>
            1. Open{" "}
            <a
              href={login.url ?? "#"}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-accent"
            >
              {login.url}
            </a>{" "}
            and sign in with the ChatGPT account the factory should use.
          </li>
          <li className="flex flex-wrap items-center gap-2">
            2. Enter this code:
            <code
              className="rounded-control bg-soft px-2 py-1 text-body font-semibold"
              data-testid="codex-login-code"
            >
              {login.code}
            </code>
            <button
              type="button"
              className="text-meta text-accent"
              onClick={() => {
                void navigator.clipboard?.writeText(login.code ?? "");
                toast({ title: "Code copied", tone: "ok" });
              }}
            >
              Copy
            </button>
          </li>
        </ol>
        <p className="text-meta text-muted">
          This page updates once you are signed in. The code expires in 15
          minutes.
        </p>
        <button
          type="button"
          className="ghost justify-self-start"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
        >
          Cancel
        </button>
      </div>
    );
  return (
    <div className="grid gap-2">
      {status === "succeeded" && (
        <p className="text-meta font-medium">Logged in. New runs use it.</p>
      )}
      {status === "failed" && login?.error && (
        <p className="form-error" role="alert">
          The login failed: {login.error}
        </p>
      )}
      {start.error && (
        <p className="form-error" role="alert">
          {start.error.message}
        </p>
      )}
      <button
        type="button"
        className="primary justify-self-start"
        disabled={start.isPending}
        onClick={() => start.mutate()}
      >
        {status === "succeeded" ? "Log in again" : "Log in to Codex"}
      </button>
    </div>
  );
}

/**
 * pi's login for one provider: pick the provider, then sign in at the link and
 * enter the device code there, or paste back the code the sign-in page shows.
 */
export function PiLoginPanel({
  login,
  providers,
}: {
  login: CodexLogin | null;
  providers: string[];
}) {
  const client = useQueryClient();
  const toast = useToast();
  const providerId = useId();
  const codeId = useId();
  const [provider, setProvider] = useState(
    login?.provider ?? providers[0] ?? "anthropic",
  );
  const [code, setCode] = useState("");
  const refresh = () =>
    client.invalidateQueries({ queryKey: harnessLoginsQuery.queryKey });
  const start = useMutation({ mutationFn: startPiLogin, onSettled: refresh });
  const submit = useMutation({
    mutationFn: submitPiLoginCode,
    onSettled: refresh,
    onSuccess: () => setCode(""),
  });
  const cancel = useMutation({
    mutationFn: cancelPiLogin,
    onSettled: refresh,
    onSuccess: () => toast({ title: "Pi login cancelled", tone: "ok" }),
  });
  const status = login?.status ?? "idle";
  useLoginDone(status);
  if (status === "starting")
    return (
      <p className="text-meta text-muted">
        Asking Pi for a {login?.provider} sign-in link…
      </p>
    );
  if (status === "waiting" && login)
    return (
      <div className="grid gap-2" aria-live="polite">
        <ol className="grid gap-1 text-meta">
          <li>
            1. Open{" "}
            <a
              href={login.url ?? "#"}
              target="_blank"
              rel="noreferrer"
              className="font-medium break-all text-accent"
            >
              {login.code ? login.url : `the ${login.provider} sign-in page`}
            </a>{" "}
            and sign in with the account the factory should use.
          </li>
          {login.code ? (
            <li className="flex flex-wrap items-center gap-2">
              2. Enter this code:
              <code
                className="rounded-control bg-soft px-2 py-1 text-body font-semibold"
                data-testid="pi-login-code"
              >
                {login.code}
              </code>
            </li>
          ) : login.paste ? (
            <li>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) submit.mutate(code.trim());
                }}
              >
                <label htmlFor={codeId}>
                  2. Paste the code the page shows:
                </label>
                <input
                  id={codeId}
                  className="input"
                  autoComplete="off"
                  spellCheck={false}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button
                  type="submit"
                  className="primary"
                  disabled={submit.isPending || !code.trim()}
                >
                  Send code
                </button>
              </form>
            </li>
          ) : (
            <li>2. Checking the code…</li>
          )}
        </ol>
        {submit.error && (
          <p className="form-error" role="alert">
            {submit.error.message}
          </p>
        )}
        <p className="text-meta text-muted">
          This page updates once you are signed in.
        </p>
        <button
          type="button"
          className="ghost justify-self-start"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
        >
          Cancel
        </button>
      </div>
    );
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start.mutate(provider.trim());
      }}
    >
      {status === "succeeded" && (
        <p className="text-meta font-medium">
          Logged in to {login?.provider}. New runs use it.
        </p>
      )}
      {status === "failed" && login?.error && (
        <p className="form-error" role="alert">
          The login failed: {login.error}
        </p>
      )}
      {start.error && (
        <p className="form-error" role="alert">
          {start.error.message}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={providerId} className="text-meta">
          Provider
        </label>
        <input
          id={providerId}
          className="input"
          list={`${providerId}-list`}
          autoComplete="off"
          spellCheck={false}
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
        />
        <datalist id={`${providerId}-list`}>
          {[...new Set([...providers, "anthropic", "openai-codex"])].map(
            (p) => (
              <option key={p} value={p} />
            ),
          )}
        </datalist>
        <button
          type="submit"
          className="primary"
          disabled={start.isPending || !provider.trim()}
        >
          {status === "succeeded" ? "Log in again" : "Log in to Pi"}
        </button>
      </div>
    </form>
  );
}

const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Settings → Harness logins: each harness's login, and the logins Nakara runs for Codex and Pi. */
export function HarnessLoginsSection() {
  const { data } = useHarnessLogins();
  return (
    <section className="box" aria-labelledby="settings-harness-logins">
      <h2 id="settings-harness-logins" className="box-row font-semibold">
        Harness logins
      </h2>
      <div className="box-row">
        <p className="text-muted">
          The logins factory runs use. A harness needs a new login when its last
          run failed on its login.
        </p>
      </div>
      {!data && <div className="box-row text-muted">Loading…</div>}
      {data?.map((h) => (
        <div
          key={h.harness}
          className="box-row grid gap-2"
          data-testid={`harness-login-${h.harness}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{HARNESS_NAME[h.harness]}</h3>
            {h.failure ? (
              <span className="chip bg-bad-soft text-bad">
                Needs a new login
              </span>
            ) : (
              <span className="chip border border-line">
                {h.loggedInAt
                  ? `Logged in ${time(h.loggedInAt)}`
                  : "No login failure"}
              </span>
            )}
          </div>
          {h.failure && (
            <p className="text-meta text-muted">
              <Link
                to="/runs/$runId"
                params={{ runId: String(h.failure.runId) }}
                className="text-accent"
              >
                Run #{h.failure.runId}
              </Link>{" "}
              failed at {time(h.failure.at)}: {h.failure.error}
            </p>
          )}
          {h.harness === "codex" ? (
            <CodexLoginPanel login={h.login} />
          ) : h.harness === "pi" ? (
            <PiLoginPanel login={h.login} providers={h.providers} />
          ) : (
            <p className="text-meta text-muted">
              Run <code>claude setup-token</code> on the server and set{" "}
              <code>CLAUDE_CODE_OAUTH_TOKEN</code> in Nakara's environment, then
              restart Nakara.
            </p>
          )}
        </div>
      ))}
    </section>
  );
}
