import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import type {
  CheckGroup,
  CheckState,
  SetupCheckDto,
} from "../../src/web/api.ts";
import {
  githubAppManifest,
  githubAppQuery,
  setGithubWebhooks,
  setupQuery,
  verifyToken,
} from "../lib/api";
import { plural, relativeTime } from "../lib/format";
import { Icon, type IconName } from "../ui/icons";

export const Route = createFileRoute("/setup")({
  staticData: { title: "Setup" },
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(setupQuery);
  },
  component: Setup,
});

const GROUPS: CheckGroup[] = ["Host", "Credentials", "Factories", "Operations"];
const STATE: Record<
  CheckState,
  { label: string; icon: IconName; tile: string; text: string }
> = {
  ok: {
    label: "OK",
    icon: "check",
    tile: "bg-ok-soft text-ok",
    text: "text-ok",
  },
  warn: {
    label: "Needs attention",
    icon: "circle-alert",
    tile: "bg-attn-soft text-attn",
    text: "text-attn",
  },
  fail: {
    label: "Broken",
    icon: "circle-alert",
    tile: "bg-bad-soft text-bad",
    text: "text-bad",
  },
};

function Setup() {
  const client = useQueryClient();
  const { data, isError, isFetching } = useQuery(setupQuery);
  const toFix = data ? data.counts.fail + data.counts.warn : 0;
  return (
    <section className="page">
      <div className="page-in">
        <div className="page-head">
          <div className="min-w-0">
            <h1 className="page-name text-page-title">Setup</h1>
            <p className="page-description">
              What this Nakara instance needs to run.{" "}
              {data
                ? toFix
                  ? `${plural(toFix, "check")} ${toFix === 1 ? "needs" : "need"} a fix.`
                  : "Everything is in place."
                : null}
            </p>
          </div>
          <button
            type="button"
            className="ghost flex items-center gap-1"
            disabled={isFetching}
            onClick={() =>
              void client.invalidateQueries({ queryKey: ["setup"] })
            }
          >
            <Icon name="refresh" className="h-3 w-3" />
            {isFetching ? "Checking…" : "Check again"}
          </button>
        </div>
        {!data ? (
          <p role="status" className="text-muted">
            {isError ? "Setup checks unavailable. Retrying…" : "Checking…"}
          </p>
        ) : (
          <>
            <p role="status" className="flex flex-wrap gap-3 text-meta">
              <span className={STATE.fail.text}>{data.counts.fail} broken</span>
              <span className={STATE.warn.text}>
                {data.counts.warn} need attention
              </span>
              <span className={STATE.ok.text}>{data.counts.ok} ok</span>
            </p>
            {GROUPS.map((group) => {
              const checks = data.checks.filter((c) => c.group === group);
              const id = `setup-${group.toLowerCase()}`;
              return checks.length === 0 ? null : (
                <section
                  key={group}
                  className="setup-group"
                  aria-labelledby={id}
                >
                  <h2 id={id} className="setup-group-title">
                    {group}
                  </h2>
                  <ul className="setup-checks">
                    {checks.map((check) => (
                      <li key={check.id} className="check-row">
                        <Check check={check} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </>
        )}
        <GithubAppSection />
      </div>
    </section>
  );
}

/** Post the manifest to GitHub as a form: GitHub takes it only that way. */
function postManifest(action: string, manifest: string) {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = manifest;
  form.append(field);
  document.body.append(form);
  form.submit();
}

/**
 * Nakara's GitHub App (#187): its own read-only identity and rate limit for
 * polling, made in one click and installed on each owner of the factories'
 * repositories.
 */
type Webhooks = Awaited<
  ReturnType<NonNullable<typeof githubAppQuery.queryFn>>
>["webhooks"];

/** GitHub webhooks (#187): off by default; on, GitHub tells Nakara of a change within seconds. */
function WebhooksRow({ webhooks }: { webhooks: Webhooks }) {
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: setGithubWebhooks,
    onSettled: () => queryClient.invalidateQueries(githubAppQuery),
  });
  const last = webhooks.lastDelivery;
  return (
    <div className="grid gap-1 border-t border-line pt-2">
      <p>
        <span className="font-semibold">Webhooks: </span>
        {webhooks.on ? (
          <span className="text-ok">on</span>
        ) : (
          <span className="text-muted">off</span>
        )}
        {" · "}
        {webhooks.on
          ? "GitHub tells Nakara of a change within seconds; the poll only reconciles every 10 minutes."
          : "Nakara polls GitHub every minute."}
      </p>
      {webhooks.url ? (
        <>
          <p className="text-muted">
            GitHub delivers to <code>{webhooks.url}</code>. It must reach Nakara
            without another login in front.
          </p>
          {webhooks.on && (
            <p aria-live="polite">
              Last delivery:{" "}
              {last
                ? `${last.event} · ${relativeTime(last.at)}${last.outcome === "repeated" ? " (repeated)" : ""}`
                : "none yet"}
              {webhooks.refused > 0 && (
                <span className="text-attn">
                  {" · "}
                  {webhooks.refused === 1
                    ? "1 delivery"
                    : `${webhooks.refused} deliveries`}{" "}
                  refused for a bad signature since start
                </span>
              )}
            </p>
          )}
          {webhooks.on && webhooks.settingsUrl && (
            <p className="text-muted">
              The App must be subscribed to {webhooks.events.join(", ")}: an App
              made before webhooks needs them ticked in{" "}
              <a href={webhooks.settingsUrl} target="_blank" rel="noreferrer">
                its permissions and events
              </a>
              .
            </p>
          )}
          {toggle.error && (
            <p className="form-error" role="alert">
              {toggle.error.message}
            </p>
          )}
          <div>
            <button
              type="button"
              disabled={toggle.isPending}
              onClick={() => toggle.mutate(!webhooks.on)}
            >
              {toggle.isPending
                ? webhooks.on
                  ? "Turning off…"
                  : "Turning on…"
                : webhooks.on
                  ? "Turn webhooks off"
                  : "Turn webhooks on"}
            </button>
          </div>
        </>
      ) : (
        <p className="text-muted">
          Webhooks need an address GitHub can reach: set{" "}
          <code>NAKARA_PUBLIC_URL</code> (a domain or a tunnel) and restart.
        </p>
      )}
    </div>
  );
}

function GithubAppSection() {
  const { data, isError } = useQuery(githubAppQuery);
  const [organization, setOrganization] = useState("");
  const create = useMutation({
    mutationFn: () => githubAppManifest(organization.trim() || null),
    onSuccess: ({ action, manifest }) => postManifest(action, manifest),
  });
  const created =
    new URLSearchParams(window.location.search).get("github-app") === "created";
  const uncovered = data?.repositories.filter((r) => !r.covered) ?? [];
  return (
    <section className="setup-group" aria-labelledby="setup-github-app">
      <h2 id="setup-github-app" className="setup-group-title">
        GitHub App
      </h2>
      {!data ? (
        <p role="status" className="text-muted">
          {isError ? "The GitHub App is unavailable. Retrying…" : "Reading…"}
        </p>
      ) : data.app ? (
        <div className="grid gap-2 text-meta">
          {created && (
            <p role="status" className="font-semibold text-ok">
              The App is made. Install it on the accounts that own your
              repositories.
            </p>
          )}
          <p>
            <a href={data.app.url} target="_blank" rel="noreferrer">
              {data.app.name}
            </a>{" "}
            polls GitHub with its own read-only token and rate limit. Installed
            on:{" "}
            {data.installations.length
              ? data.installations.join(", ")
              : "no account yet"}
            .
          </p>
          {uncovered.length > 0 && (
            <p className="text-attn">
              Not covered, read with your own token:{" "}
              {uncovered.map((r) => r.repo).join(", ")}.
            </p>
          )}
          {data.error && (
            <p className="form-error" role="alert">
              {data.error}
            </p>
          )}
          {data.installUrl && (
            <p>
              <a href={data.installUrl} target="_blank" rel="noreferrer">
                Install on an account
              </a>
            </p>
          )}
          <WebhooksRow webhooks={data.webhooks} />
        </div>
      ) : (
        <div className="grid gap-2 text-meta">
          <p className="text-muted">
            Without an App, Nakara polls GitHub with your own token and shares
            its rate limit with the agents. An App reads with its own read-only
            token and its own rate limit.
          </p>
          <label className="grid gap-1">
            <span>Organization (empty: your personal account)</span>
            <input
              value={organization}
              onChange={(event) => setOrganization(event.target.value)}
              placeholder="acme"
              autoComplete="off"
            />
          </label>
          <div>
            <button
              type="button"
              disabled={create.isPending}
              onClick={() => create.mutate()}
            >
              {create.isPending ? "Opening GitHub…" : "Create GitHub App"}
            </button>
          </div>
          {create.isError && (
            <p className="form-error" role="alert">
              {create.error.message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function Check({ check }: { check: SetupCheckDto }) {
  const look = STATE[check.state];
  const { verify } = check;
  const test = useMutation({
    mutationFn: () => verifyToken(verify ?? "agent"),
  });
  const result = test.data;
  return (
    <>
      <span className={`check-tile ${look.tile}`}>
        <Icon name={look.icon} className="h-4 w-4" />
        {check.state === "ok" && <span className="sr-only">{look.label}</span>}
      </span>
      <div className="grid min-w-0 flex-1 gap-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold">{check.title}</span>
          {check.state !== "ok" && (
            <span className={`check-state ${look.tile}`}>{look.label}</span>
          )}
        </p>
        <p className="text-meta text-muted">{check.detail}</p>
        {check.fix && (
          <p className="text-meta">
            <span className="font-semibold">Fix: </span>
            {check.fix}
          </p>
        )}
        {verify && (
          <div className="grid gap-1">
            <div>
              <button
                type="button"
                className="ghost flex items-center gap-1"
                disabled={test.isPending}
                onClick={() => test.mutate()}
              >
                <Icon name="refresh" className="h-3 w-3" />
                {test.isPending ? "Asking GitHub…" : "Verify with GitHub"}
              </button>
            </div>
            {test.isError && (
              <p className="form-error" role="alert">
                {test.error.message}
              </p>
            )}
            {result && (
              <div role="status" className="grid gap-1 text-meta">
                <p className={`font-semibold ${STATE[result.state].text}`}>
                  {STATE[result.state].label}: {result.detail}
                </p>
                <ul className="grid gap-1 text-muted">
                  {result.repos.map((r) => (
                    <li key={r.repo}>
                      {r.repo}:{" "}
                      {r.reachable
                        ? r.canPush === null
                          ? "reachable"
                          : r.canPush
                            ? "reachable, push allowed"
                            : "reachable, read-only"
                        : "not reachable"}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
