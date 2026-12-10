import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type {
  CheckGroup,
  CheckState,
  SetupCheckDto,
} from "../../src/web/api.ts";
import { setupQuery, verifyToken } from "../lib/api";
import { plural } from "../lib/format";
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
            <h1 className="text-page-title">Setup</h1>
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
      </div>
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
