import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { useToast } from "../../app/toast";
import {
  cancelCodexLogin,
  harnessLoginsQuery,
  startCodexLogin,
} from "../../lib/api";

type Logins = Awaited<
  ReturnType<NonNullable<typeof harnessLoginsQuery.queryFn>>
>;
type CodexLogin = NonNullable<Logins[number]["login"]>;

const NAME = { codex: "Codex", claude: "Claude" } as const;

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
  // A login that just finished clears the Inbox card and the badge now: live
  // events may not reach the page behind some proxies, the poll does.
  const previous = useRef(status);
  useEffect(() => {
    if (status === "succeeded" && previous.current !== "succeeded")
      for (const key of ["inbox", "status"])
        void client.invalidateQueries({ queryKey: [key] });
    previous.current = status;
  }, [status, client]);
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

const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Settings → Harness logins: each harness's login, and Codex's device login. */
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
            <h3 className="font-semibold">{NAME[h.harness]}</h3>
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
