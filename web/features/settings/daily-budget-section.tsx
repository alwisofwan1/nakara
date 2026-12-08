import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useToast } from "../../app/toast";
import { saveLimits } from "../../lib/api";

/** A factory's Daily Budget as Settings reads it. */
export interface DailyBudget {
  /** The cap in effect; null when there is none. */
  usd: number | null;
  /** The Operator's value, 0 for "no cap"; null uses the default. */
  saved: number | null;
  /** `NAKARA_DAILY_BUDGET_USD`; null when unset. */
  default: number | null;
}

const money = (usd: number) =>
  `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;

const capText = (usd: number | null) => (usd === null ? "no cap" : money(usd));

/**
 * A factory's Daily Budget: the cap on what its Runs cost per UTC day. Unlike
 * the limits above, Work Items do not copy it: it applies at once.
 */
export function DailyBudgetSection({
  slug,
  budget,
  spentUsd,
}: {
  slug: string;
  budget: DailyBudget;
  /** What the factory's Runs cost since 00:00 UTC. */
  spentUsd: number;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const saved = budget.saved === null ? "" : String(budget.saved);
  const [value, setValue] = useState(saved);
  const [invalid, setInvalid] = useState<string | null>(null);
  // The text last saved or sent: Enter then blur saves once.
  const committed = useRef(saved);
  // Another tab's edit arrives through /api/events.
  useEffect(() => {
    committed.current = saved;
    setValue(saved);
  }, [saved]);
  const save = useMutation({
    mutationFn: (next: number | null) =>
      saveLimits(slug, { dailyBudgetUsd: next }),
    onSuccess: (_, next) => {
      for (const queryKey of [["factories", slug], ["inbox"]])
        void client.invalidateQueries({ queryKey });
      toast({
        title: "Daily budget saved",
        description:
          next === null
            ? `Default (${capText(budget.default)}).`
            : next === 0
              ? "No cap."
              : `${money(next)} per UTC day.`,
        tone: "ok",
      });
    },
  });
  const commit = (input: HTMLInputElement) => {
    const text = input.value.trim();
    if (!input.checkValidity()) {
      setInvalid(input.validationMessage);
      return;
    }
    if (text === committed.current) return;
    committed.current = text;
    save.mutate(text === "" ? null : Number(text), {
      onError: () => {
        committed.current = saved;
      },
    });
  };
  const held = budget.usd !== null && spentUsd >= budget.usd;
  return (
    <section className="box" aria-labelledby="settings-daily-budget">
      <h2 id="settings-daily-budget" className="box-row font-semibold">
        Daily budget
      </h2>
      <div className="box-row grid gap-xs">
        <div className="limit-row">
          <label htmlFor="daily-budget" className="field-label">
            Per UTC day
            <span className="field-hint">all Work Items</span>
          </label>
          <span className="limit-input">
            <span aria-hidden="true">$</span>
            <input
              id="daily-budget"
              className="input input-narrow"
              type="number"
              inputMode="decimal"
              min={0}
              max={1000}
              step={0.5}
              placeholder={`Default: ${capText(budget.default)}`}
              value={value}
              aria-invalid={invalid ? true : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                setInvalid(null);
                save.reset();
              }}
              onBlur={(event) => commit(event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit(event.currentTarget);
              }}
            />
          </span>
        </div>
        <p className="text-muted">
          At the cap the factory starts no new Run, Foreman turns included,
          until 00:00 UTC. Runs already running finish. It applies at once. 0 is
          no cap; leave it empty for the default.
        </p>
        <p className={held ? "text-attention" : "text-muted"} role="status">
          Spent today: {money(spentUsd)}
          {budget.usd === null ? "" : ` of ${money(budget.usd)}`}
          {held ? ". New Runs wait." : ""}
        </p>
        {(invalid ?? save.error) && (
          <p className="form-error" role="alert">
            {invalid ?? save.error?.message}
          </p>
        )}
      </div>
    </section>
  );
}
