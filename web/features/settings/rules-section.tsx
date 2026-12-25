import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useToast } from "../../app/toast";
import {
  checkRules,
  decideRules,
  type RulesDecision,
  rulesQuery,
  saveLimits,
} from "../../lib/api";
import { INHERIT, type ModelChoice } from "../models/model-choice";
import { ModelPicker } from "../models/model-picker";
import { evidenceText, FIELD_LABEL, STRENGTH, valueText } from "./rules";

type Rules = Awaited<
  ReturnType<NonNullable<ReturnType<typeof rulesQuery>["queryFn"]>>
>;
export type Proposal = Rules["proposals"][number];

/**
 * The rules check: Nakara reads the repositories and proposes how to work in
 * them. Branch rules that most merged pull requests follow are applied and
 * can be undone; the rest waits here for the Operator.
 */
export function RulesSection({
  slug,
  settings,
  foreman,
}: {
  slug: string;
  /** What one check may cost, and its model; null is the Foreman's. */
  settings: { usd: number; model: ModelChoice | null };
  /** The harness the Foreman runs on. */
  foreman: string;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const { data, error } = useQuery(rulesQuery(slug));
  const refresh = () =>
    void client.invalidateQueries({ queryKey: ["factories", slug] });
  const start = useMutation({
    mutationFn: () => checkRules(slug),
    onSuccess: refresh,
  });
  const decide = useMutation({
    mutationFn: (decision: RulesDecision) => decideRules(slug, decision),
    onSettled: refresh,
    onSuccess: (_, { decision, ids }) => {
      const rules = ids.length === 1 ? "Rule" : `${ids.length} rules`;
      toast({
        title: `${rules} ${{ approve: "approved", refuse: "refused", undo: "undone" }[decision]}`,
        description:
          decision === "refuse"
            ? "Nakara does not propose it again."
            : "It applies to Work Items that start from now on.",
        tone: "ok",
      });
    },
  });
  const save = useMutation({
    mutationFn: (edit: Parameters<typeof saveLimits>[1]) =>
      saveLimits(slug, edit),
    onSuccess: () => {
      refresh();
      toast({
        title: "Rules check saved",
        description: "The next check uses it.",
        tone: "ok",
      });
    },
  });
  const [usd, setUsd] = useState(String(settings.usd));
  const check = data?.check;
  const running = check?.status === "running" || start.isPending;
  const waiting = data?.proposals.filter((p) => p.status === "waiting") ?? [];
  const applied = data?.proposals.filter((p) => p.status === "applied") ?? [];
  const failure = error ?? start.error ?? decide.error ?? save.error;
  const act = (ids: number[], decision: RulesDecision["decision"]) =>
    decide.mutate({ ids, decision });
  return (
    <section className="box" aria-labelledby="settings-rules">
      <div className="box-row flex flex-wrap items-center gap-2">
        <h2 id="settings-rules" className="flex-1 font-semibold">
          Proposed rules
        </h2>
        {waiting.length > 1 && (
          <button
            type="button"
            className="ghost"
            disabled={decide.isPending}
            onClick={() =>
              act(
                waiting.map((p) => p.id),
                "approve",
              )
            }
          >
            Approve all {waiting.length}
          </button>
        )}
        <button
          type="button"
          className="ghost"
          disabled={running}
          onClick={() => start.mutate()}
        >
          {running ? "Checking…" : check ? "Check again" : "Check repositories"}
        </button>
      </div>
      <p className="box-row text-muted">
        Nakara reads the repositories' documents, CI and merged pull requests,
        and proposes how to work in them. Branch rules that most merged pull
        requests follow are applied at once, and you can undo them. Everything
        else waits for you, and so does a rule the Foreman proposes during a
        Work Item.
      </p>
      {failure && (
        <p className="box-row form-error" role="alert">
          {failure.message}
        </p>
      )}
      {check && check.status !== "running" && (
        <p className="box-row text-meta text-muted" role="status">
          {check.status === "failed"
            ? `The last check failed: ${check.error}`
            : waiting.length + applied.length === 0
              ? "The last check found nothing new."
              : "The last check is done."}{" "}
          It cost ${check.costUsd.toFixed(2)}.
        </p>
      )}
      {check?.status === "done" && check.error && (
        <p className="box-row text-meta whitespace-pre-line" role="status">
          {check.error}
        </p>
      )}
      <ProposalList
        label="Rules that wait for you"
        proposals={waiting}
        saving={decide.isPending}
        actions={[
          { label: "Approve", decision: "approve" },
          { label: "Refuse", decision: "refuse" },
        ]}
        onDecide={act}
      />
      <ProposalList
        label="Rules Nakara applied"
        proposals={applied}
        saving={decide.isPending}
        actions={[{ label: "Undo", decision: "undo" }]}
        onDecide={act}
      />
      {check && check.needs.length > 0 && (
        <div className="box-row grid gap-1">
          <h3 className="field-label">The container may lack</h3>
          <ul className="grid gap-1 border-t-0 text-meta">
            {check.needs.map((need) => (
              <li key={`${need.repo} ${need.what}`}>
                <code>{need.what}</code>{" "}
                <span className="text-muted">for {need.repo}</span>
              </li>
            ))}
          </ul>
          <p className="text-meta text-muted">
            Add tools to the runner's image and sites to its egress. Nakara does
            not change them by itself.
          </p>
        </div>
      )}
      <div className="box-row flex flex-wrap items-end gap-3">
        <div className="grid min-w-56 flex-1 gap-1">
          <span className="field-label">Model of the check</span>
          <ModelPicker
            label="Model of the check"
            value={settings.model ?? INHERIT}
            inherited={{ harness: foreman, label: "the Foreman's" }}
            disabled={save.isPending}
            onChange={(next) =>
              save.mutate({
                rulesCheckModel: next.harness
                  ? {
                      harness: next.harness as "claude",
                      model: next.model,
                      effort: next.effort,
                    }
                  : null,
              })
            }
          />
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ rulesCheckUsd: Number(usd) });
          }}
        >
          <div className="grid gap-1">
            <label htmlFor="rules-check-usd" className="field-label">
              Most one check may cost ($)
            </label>
            <input
              id="rules-check-usd"
              className="input"
              type="number"
              required
              min={0.5}
              max={20}
              step={0.5}
              value={usd}
              onChange={(event) => setUsd(event.target.value)}
            />
          </div>
          <button
            type="submit"
            className="ghost"
            disabled={save.isPending || Number(usd) === settings.usd}
          >
            Save
          </button>
        </form>
      </div>
    </section>
  );
}

function ProposalList({
  label,
  proposals,
  actions,
  saving,
  onDecide,
}: {
  label: string;
  proposals: Proposal[];
  actions: { label: string; decision: RulesDecision["decision"] }[];
  saving: boolean;
  onDecide: (ids: number[], decision: RulesDecision["decision"]) => void;
}) {
  if (!proposals.length) return null;
  return (
    <div className="box-row grid gap-3">
      <h3 className="field-label">{label}</h3>
      <ul aria-label={label} className="grid gap-4 border-t-0">
        {proposals.map((p) => (
          <li key={p.id} className="flex flex-wrap items-start gap-3">
            <div className="grid min-w-56 flex-1 gap-1">
              <p className="flex flex-wrap items-center gap-2">
                <span>
                  {FIELD_LABEL[p.field]} of <code>{p.repo}</code>
                </span>
                <span className="chip border border-line">
                  {p.itemId === null ? (
                    STRENGTH[p.strength]
                  ) : (
                    <Link
                      to="/items/$itemId"
                      params={{ itemId: String(p.itemId) }}
                    >
                      Foreman, #{p.itemId}
                    </Link>
                  )}
                </span>
              </p>
              {p.field === "meta" ? (
                <p>{valueText(p)}</p>
              ) : (
                <pre className="overflow-x-auto font-mono whitespace-pre-wrap">
                  {valueText(p)}
                </pre>
              )}
              {p.replaces !== null && (
                <p className="text-meta text-attn">
                  It replaces {valueText({ field: "setup", value: p.replaces })}
                </p>
              )}
              {p.evidence.length > 0 && (
                <ul className="grid gap-1 border-t-0 text-meta text-muted">
                  {p.evidence.map((e) => (
                    <li key={evidenceText(e)}>{evidenceText(e)}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex gap-2">
              {actions.map((action) => (
                <button
                  key={action.decision}
                  type="button"
                  className="ghost"
                  aria-label={`${action.label} ${FIELD_LABEL[p.field].toLowerCase()} of ${p.repo}`}
                  disabled={saving}
                  onClick={() => onDecide([p.id], action.decision)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
