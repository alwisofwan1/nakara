import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type {
  InboxBudgetDto,
  InboxConnectorDto,
  InboxLessonDto,
  InboxLoginDto,
  InboxReachDto,
  InboxRulesDto,
} from "../../../src/web/api.ts";
import { FactoryTag } from "../../app/factory";
import { useToast } from "../../app/toast";
import {
  decideLesson,
  decideReach,
  dismissConnectorAlert,
  dismissRules,
} from "../../lib/api";
import { timeOfDay } from "../../lib/format";
import { Icon } from "../../ui/icons";
import {
  CodexLoginPanel,
  HARNESS_NAME,
  PiLoginPanel,
  useHarnessLogins,
} from "../settings/harness-logins";

// The Inbox's notices and lesson cards, unchanged from the earlier page:
// what waits on the Operator besides a work item's own decision.

/** A reload that widens what agents can reach: the operator approves or rejects it here. */
export function ReachRow({ held }: { held: InboxReachDto }) {
  const client = useQueryClient();
  const toast = useToast();
  const decide = useMutation({
    mutationFn: (approve: boolean) => decideReach(held.factory, approve),
    onSuccess: (_, approve) => {
      for (const queryKey of [["inbox"], ["definition"], ["status"]])
        void client.invalidateQueries({ queryKey });
      toast({
        title: approve ? "Wider reach approved." : "Wider reach rejected.",
        description: held.factory,
        tone: "ok",
      });
    },
    onError: (error) =>
      toast({ title: error.message, description: held.factory, tone: "bad" }),
  });
  return (
    <section className="grid gap-2 rounded-control bg-soft p-3">
      <h3 className="flex items-center gap-2 text-meta font-semibold text-attn">
        <Icon name="circle-alert" className="h-3 w-3" />
        Wider agent reach
        <FactoryTag slug={held.factory} />
      </h3>
      <p className="text-meta text-muted">
        A reload adds this. The previous definition keeps running until you
        decide.
      </p>
      <ul className="grid gap-1 font-mono text-meta">
        {held.added.map((line) => (
          <li key={line}>+ {line}</li>
        ))}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className="primary"
          disabled={decide.isPending}
          onClick={() => decide.mutate(true)}
        >
          Approve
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
  );
}

/** A harness whose last run failed on its login: every run on it fails until the Operator logs in again. */
export function LoginRow({ login }: { login: InboxLoginDto }) {
  const logins = useHarnessLogins().data;
  const own = logins?.find((l) => l.harness === login.harness);
  return (
    <section className="grid gap-2 rounded-control bg-soft p-3">
      <h3 className="flex items-center gap-2 text-meta font-semibold text-bad">
        <Icon name="circle-alert" className="h-3 w-3" />
        {HARNESS_NAME[login.harness]} needs a new login
        <FactoryTag slug={login.factory} />
      </h3>
      <p className="text-meta text-muted">
        <Link
          to="/runs/$runId"
          params={{ runId: String(login.runId) }}
          className="text-accent"
        >
          Run #{login.runId}
        </Link>{" "}
        failed at {timeOfDay(login.at)}: {login.error} Runs on{" "}
        {HARNESS_NAME[login.harness]} fail until it is logged in again; agents
        with a fallback harness move to it meanwhile.
      </p>
      {login.harness === "codex" ? (
        <CodexLoginPanel login={own?.login ?? null} />
      ) : login.harness === "pi" ? (
        <PiLoginPanel
          login={own?.login ?? null}
          providers={own?.providers ?? []}
        />
      ) : (
        <Link
          to="/settings"
          hash="settings-harness-logins"
          className="justify-self-start text-meta font-medium text-accent"
        >
          How to log in again
        </Link>
      )}
    </section>
  );
}

/** A Connector whose reads fail (#243, Q6): shown once, until it recovers and fails again. */
export function ConnectorAlertRow({ alert }: { alert: InboxConnectorDto }) {
  const client = useQueryClient();
  const dismiss = useMutation({
    mutationFn: () => dismissConnectorAlert(alert.factory, alert.connector),
    onSuccess: () => {
      for (const queryKey of [["inbox"], ["status"]])
        void client.invalidateQueries({ queryKey });
    },
  });
  return (
    <section className="grid gap-2 rounded-control bg-soft p-3">
      <h3 className="flex items-center gap-2 text-meta font-semibold text-bad">
        <Icon name="plug" className="h-3 w-3" />
        {alert.connector} is failing
        <FactoryTag slug={alert.factory} />
      </h3>
      <p className="text-meta text-muted">
        Since {timeOfDay(alert.since)}: {alert.reason}
        {/[.!?]$/.test(alert.reason) ? "" : "."} Conversations go on without it
        until it works again.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to="/f/$slug/connectors"
          params={{ slug: alert.factory }}
          className="text-meta font-medium text-accent"
        >
          Open Connectors to test it
        </Link>
        <button
          type="button"
          className="ghost ml-auto"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}
        >
          Dismiss
        </button>
      </div>
    </section>
  );
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Rules a check or a Foreman proposed: decided in Settings, or dismissed until another comes. */
export function RulesRow({ news }: { news: InboxRulesDto }) {
  const client = useQueryClient();
  const toast = useToast();
  const dismiss = useMutation({
    mutationFn: () => dismissRules(news.factory, news.last),
    onSuccess: () => {
      for (const queryKey of [["inbox"], ["status"]])
        void client.invalidateQueries({ queryKey });
    },
    onError: (error) =>
      toast({ title: error.message, description: news.factory, tone: "bad" }),
  });
  return (
    <section className="grid gap-2 rounded-control bg-soft p-3">
      <h3 className="flex items-center gap-2 text-meta font-semibold text-accent">
        <Icon name="sparkles" className="h-3 w-3" />
        Proposed rules
        <FactoryTag slug={news.factory} />
      </h3>
      <p className="text-meta text-muted">
        {news.waiting > 0 &&
          `${count(news.waiting, "rule")} ${news.waiting === 1 ? "waits" : "wait"} for you. `}
        {news.applied > 0 &&
          `Nakara applied ${count(news.applied, "branch rule")}, and you can undo ${news.applied === 1 ? "it" : "them"}.`}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to="/f/$slug/settings"
          params={{ slug: news.factory }}
          hash="settings-rules"
          className="text-meta font-medium text-accent"
        >
          Look at the rules
        </Link>
        <button
          type="button"
          className="ghost ml-auto"
          aria-label={`Dismiss the proposed rules of ${news.factory}`}
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}
        >
          Dismiss
        </button>
      </div>
    </section>
  );
}

/** A factory its Daily Budget holds while work waits: it resumes at 00:00 UTC, or now when the Operator raises the cap. */
export function BudgetRow({ held }: { held: InboxBudgetDto }) {
  return (
    <section className="grid gap-2 rounded-control bg-soft p-3">
      <h3 className="flex items-center gap-2 text-meta font-semibold text-attn">
        <Icon name="circle-alert" className="h-3 w-3" />
        Daily budget reached
        <FactoryTag slug={held.factory} />
      </h3>
      <p className="text-meta text-muted">
        Its Runs cost {money(held.spentUsd)} today, of {money(held.capUsd)}.
        Work waits until {timeOfDay(held.resetsAt)} (00:00 UTC), or until you
        raise the cap.
      </p>
      <Link
        to="/f/$slug/settings"
        params={{ slug: held.factory }}
        hash="settings-daily-budget"
        className="justify-self-start text-meta font-medium text-accent"
      >
        Raise the daily budget
      </Link>
    </section>
  );
}

const money = (usd: number) => `$${usd.toFixed(2)}`;

/** A lesson a reflect run proposed: approving writes it to the factory's learnings skill. */
export function LessonRow({ lesson }: { lesson: InboxLessonDto }) {
  const client = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState(lesson.lines.join("\n"));
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      decideLesson(
        lesson.id,
        approve
          ? {
              decision: "approve",
              lines: text
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean),
            }
          : { decision: "reject", reason: reason.trim() || undefined },
      ),
    onSuccess: (_, approve) => {
      for (const queryKey of [
        ["inbox"],
        ["definition"],
        ["status"],
        ["factories", lesson.factory, "lessons"],
      ])
        void client.invalidateQueries({ queryKey });
      toast({
        title: approve ? "Lesson approved." : "Lesson rejected.",
        description: lesson.factory,
        tone: "ok",
      });
    },
  });
  const id = `lesson-${lesson.id}`;
  return (
    <section
      className="grid gap-2 rounded-control bg-soft p-3"
      aria-labelledby={`${id}-title`}
    >
      <h3
        id={`${id}-title`}
        className="flex items-center gap-2 text-meta font-semibold text-accent"
      >
        <Icon name="sparkles" className="h-3 w-3" />
        Proposed lesson
        <FactoryTag slug={lesson.factory} />
      </h3>
      <p className="text-meta text-muted">
        From{" "}
        <Link to="/items/$itemId" params={{ itemId: String(lesson.itemId) }}>
          {lesson.itemTitle}
        </Link>
        . Mistake: {lesson.mistake}
      </p>
      {lesson.suggestCheck && (
        <p className="text-meta text-attn">
          A lint rule, type or test could make this mistake impossible. Consider
          adding one instead.
        </p>
      )}
      <label className="text-meta" htmlFor={`${id}-lines`}>
        Lines for every agent of this factory (one per line, at most 3)
      </label>
      <textarea
        id={`${id}-lines`}
        className="input font-mono"
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <label className="sr-only" htmlFor={`${id}-reason`}>
        Reason to reject
      </label>
      <input
        id={`${id}-reason`}
        className="input"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="Why not? (only for Reject)"
      />
      {decide.error && (
        <p className="form-error" role="alert">
          {decide.error.message}{" "}
          <Link
            to="/f/$slug/lessons"
            params={{ slug: lesson.factory }}
            className="font-semibold underline"
          >
            Open Lessons
          </Link>
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className="primary"
          disabled={decide.isPending}
          onClick={() => decide.mutate(true)}
        >
          Approve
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
  );
}
