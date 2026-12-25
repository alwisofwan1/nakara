import * as Popover from "@radix-ui/react-popover";
import * as Tabs from "@radix-ui/react-tabs";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import type { HarnessKind } from "../../../src/web/api.ts";
import { modelsQuery } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { HARNESSES, harnessInfo, isListed } from "./harnesses";
import {
  chooseModel,
  effortLabel,
  harnessOf,
  INHERIT,
  isInherited,
  type ModelChoice,
  modelLabel,
  searchModels,
} from "./model-choice";

/** What an unset choice falls back to, and how the page names it, e.g. "claude · opus". */
interface Inherited {
  harness: string;
  label: string;
}

/** The models a harness's CLI lists; a harness without a list has none, and is never asked. */
function useModels(harness: HarnessKind, enabled = true) {
  const listed = isListed(harness);
  return useQuery({
    ...modelsQuery(listed ? harness : "claude"),
    enabled: listed && enabled,
    select: (models) => (listed ? models : []),
  });
}

/**
 * The one control that chooses a harness, a model and its reasoning effort:
 * one button with a panel like bb's, with a tab per harness, search, models,
 * then reasoning. It holds no choice itself; the page stores `value`.
 */
export function ModelPicker({
  label = "Model",
  value,
  inherited,
  onChange,
  disabled = false,
  align = "start",
}: {
  /** Names the button, e.g. "Review model" where a page has several. */
  label?: string;
  value: ModelChoice;
  /** Offers "Default" when set; without it a harness is always chosen. */
  inherited?: Inherited;
  onChange: (next: ModelChoice) => void;
  disabled?: boolean;
  /** The button's edge the panel lines up with; it moves to stay on the screen. */
  align?: "start" | "end";
}) {
  const current = harnessOf(value, inherited?.harness);
  // The button names the saved model even before the panel ever opened.
  const models = useModels(current, value.model !== null).data;
  const text =
    inherited && isInherited(value)
      ? `Default (${inherited.label})`
      : modelLabel(value, models);
  const effort = value.effort && effortLabel(value.effort);
  return (
    <Popover.Root>
      <Popover.Trigger
        className="filter-button"
        disabled={disabled}
        aria-label={`${label}: ${[text, effort].filter(Boolean).join(", ")}`}
      >
        <span className="truncate">{text}</span>
        {effort && <span className="text-muted">{effort}</span>}
        <Icon name="chevron-down" className="h-3 w-3 shrink-0 text-muted" />
      </Popover.Trigger>
      <Popover.Portal>
        <ModelPanel
          value={value}
          current={current}
          inherited={inherited}
          onChange={onChange}
          align={align}
        />
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Mounted only while open, so every opening starts at the chosen harness with no search. */
function ModelPanel({
  value,
  current,
  inherited,
  onChange,
  align,
}: {
  value: ModelChoice;
  current: HarnessKind;
  inherited: Inherited | undefined;
  onChange: (next: ModelChoice) => void;
  align: "start" | "end";
}) {
  const [tab, setTab] = useState(current);
  const [search, setSearch] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const query = useModels(tab);
  const models = query.data ?? [];
  const { shown, typed } = searchModels(models, search);
  const inherits = inherited !== undefined && isInherited(value);
  /** The model chosen on the open tab; undefined when the choice is elsewhere. */
  const chosen = !inherits && tab === current ? value.model : undefined;
  const selected = models.find((m) => m.id === chosen);
  const own = harnessInfo(tab).own;
  const choose = (model: string | null) =>
    onChange(chooseModel(value, tab, model, models));

  return (
    <Popover.Content
      className="model-picker"
      aria-label="Choose a model"
      align={align}
      sideOffset={4}
      collisionPadding={16}
      onOpenAutoFocus={(event) => {
        if (!searchField.current) return;
        event.preventDefault();
        searchField.current.focus();
      }}
      onKeyDown={moveOption}
    >
      <Tabs.Root
        className="contents"
        value={tab}
        onValueChange={(next) => {
          setTab(next as HarnessKind);
          setSearch("");
        }}
      >
        <Tabs.List className="flex gap-1 border-b border-line p-1">
          {HARNESSES.map((harness) => (
            <Tabs.Trigger key={harness} value={harness} className="tab">
              {harnessInfo(harness).label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value={tab} className="contents" tabIndex={-1}>
          {isListed(tab) && (
            <label className="flex items-center gap-2 border-b border-line px-3 py-2">
              <Icon name="search" className="h-3 w-3 text-muted" />
              <input
                ref={searchField}
                className="w-full bg-bg outline-none"
                aria-label="Search models"
                placeholder="Search models, or type a model id"
                autoComplete="off"
                spellCheck={false}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          )}
          <div className="model-picker-list">
            {!search.trim() && (
              <>
                {inherited && (
                  <Option active={inherits} onClick={() => onChange(INHERIT)}>
                    Default ({inherited.label})
                  </Option>
                )}
                <Option
                  active={chosen === null}
                  hint={own.hint}
                  onClick={() => choose(null)}
                >
                  {own.label}
                </Option>
                {/* A saved id the CLI does not list still shows as the choice. */}
                {chosen && !selected && !query.isLoading && (
                  <Option active hint="Set by its id." onClick={() => {}}>
                    {chosen}
                  </Option>
                )}
              </>
            )}
            {query.isLoading && (
              <p className="px-3 py-2 text-muted" role="status">
                Asking {harnessInfo(tab).label} for its models…
              </p>
            )}
            {query.error && (
              <p className="px-3 py-2 text-attn" role="alert">
                {query.error.message}{" "}
                <button
                  type="button"
                  className="underline"
                  onClick={() => void query.refetch()}
                >
                  Retry
                </button>
              </p>
            )}
            {shown.map((model) => (
              <Option
                key={model.id}
                active={model.id === chosen}
                hint={model.id}
                title={model.description}
                onClick={() => choose(model.id)}
              >
                {model.label}
              </Option>
            ))}
            {typed && (
              <Option active={false} onClick={() => choose(typed)}>
                Use “{typed}”
              </Option>
            )}
          </div>
          {selected && selected.efforts.length > 0 && (
            <fieldset className="model-picker-efforts">
              <legend className="float-left text-muted">Reasoning</legend>
              <div className="clear-both flex flex-wrap gap-1 pt-1">
                {[null, ...selected.efforts].map((effort) => (
                  <button
                    key={effort ?? "default"}
                    type="button"
                    className="effort-option"
                    aria-pressed={value.effort === effort}
                    onClick={() => onChange({ ...value, effort })}
                  >
                    {effort
                      ? effortLabel(effort)
                      : `Default${selected.defaultEffort ? ` (${effortLabel(selected.defaultEffort)})` : ""}`}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </Tabs.Content>
      </Tabs.Root>
    </Popover.Content>
  );
}

function Option({
  active,
  hint,
  title,
  onClick,
  children,
}: {
  active: boolean;
  hint?: string;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="model-option"
      aria-pressed={active}
      title={title || undefined}
      onClick={onClick}
    >
      <span className="grid min-w-0">
        <span>{children}</span>
        {hint && (
          <span className="text-caption break-words text-muted">{hint}</span>
        )}
      </span>
      {active && <Icon name="check" className="h-3 w-3 shrink-0" />}
    </button>
  );
}

/** Up and Down walk from the search field through the options and back. */
function moveOption(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const stops = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "input, .model-option",
    ),
  ];
  const at = stops.indexOf(document.activeElement as HTMLElement);
  const next = stops[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (at === -1 || !next) return;
  event.preventDefault();
  next.focus();
}
