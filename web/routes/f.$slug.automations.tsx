import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useRouterState } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import {
  ApiError,
  automationsQuery,
  reloadDefinition,
  rememberAutomation,
  runAutomation,
  saveAutomation,
} from "../lib/api";
import { plural, problemKey, problemLocation, utc } from "../lib/format";
import { Icon } from "../ui/icons";
import { NewWorkDialog } from "../features/new-work/newWork";
import { automationPrefill } from "../features/new-work/prefill";
import { useToast } from "../app/toast";
import { usePhone } from "../app/phone";
import {
  PhoneFailure,
  PhoneHead,
  PhoneSkeleton,
  PhoneState,
  useFailure,
  usePageReturn,
} from "../app/phone-page";
import { headAction, leavePage, leftPage } from "../app/phone-page-state";
import { AutomationForm } from "../features/automations/automation-form";
import {
  AutomationFacts,
  AutomationRows,
} from "../features/automations/automation-rows";
import {
  type Automation,
  automationsHead,
  automationsView,
  nextRun,
  showDisabledHint,
  showList,
  triggerText,
} from "../features/automations/phone-automations";
import { usePane } from "../features/automations/use-pane";
import { DeleteAutomation } from "../features/automations/delete-automation";
import { NewAutomationForm } from "../features/automations/new-automation";
import {
  AutomationSwitch,
  useAutomationToggle,
} from "../features/automations/automation-switch";

export const Route = createFileRoute("/f/$slug/automations")({
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(automationsQuery(params.slug));
  },
  component: Automations,
  staticData: { title: "Automations" },
});

const PURPOSE =
  "When something happens, create a work item with these instructions. Defined in factory/automations/*.";

function Automations() {
  const { slug } = Route.useParams();
  const client = useQueryClient();
  const toast = useToast();
  const phone = usePhone();
  const { data, isError, error, refetch } = useQuery(automationsQuery(slug));
  const failure = useFailure({ data, error, refetch });
  // On a phone, Back from an item's thread opens the details it was opened from.
  const paneEntry = useRouterState({
    select: ({ location }) => location.state.pane === true,
  });
  const [reopened] = useState(() =>
    phone && paneEntry ? leftPage(slug, "automations") : undefined,
  );
  const [selected, setSelected] = useState(reopened?.open ?? null);
  const current = data?.find((automation) => automation.name === selected);
  // New automation opens the drawer empty instead of on a row.
  const [creating, setCreating] = useState(false);
  // Run now for an event-triggered automation opens New work on it.
  const [newWork, setNewWork] = useState<string | null>(null);
  // Unsaved instructions and the revision they started from; null shows the
  // saved text, so live refreshes never clobber a draft.
  const [draft, setDraft] = useState<{
    name: string;
    instructions: string;
    revision: string | null;
  } | null>(null);
  // Bumped by Reload, so the settings form starts again from the file.
  const [reloads, setReloads] = useState(0);
  const instructions =
    draft && draft.name === current?.name
      ? draft.instructions
      : (current?.instructions ?? "");
  const dirty = Boolean(current && instructions !== current.instructions);
  const saved = (ok: boolean, errors: number, title: string) =>
    toast(
      ok
        ? { title, tone: "ok" }
        : {
            title: `Saved, but the reload failed: ${plural(errors, "error")}`,
            description: "The last valid definition is still running.",
            tone: "bad",
          },
    );
  const toggle = useAutomationToggle(slug, {
    // A draft of the same file continues from the file as it is now.
    onSaved: (automation, revision) =>
      setDraft((d) =>
        d?.name === automation.name && d.revision === automation.revision
          ? { ...d, revision }
          : d,
      ),
    onReload: () => reload.mutate(),
  });
  const save = useMutation({
    mutationFn: ({
      name,
      text,
      revision,
    }: {
      name: string;
      text: string;
      revision: string;
    }) => saveAutomation(slug, name, { instructions: text, revision }),
    onSuccess: async (result, { name, text }) => {
      // What was typed meanwhile stays, and continues from the file as saved.
      const { revision } = result;
      rememberAutomation(client, slug, name, revision);
      setDraft((d) => (d?.name === name ? { ...d, revision } : d));
      await client.invalidateQueries({ queryKey: ["automations"] });
      setDraft((d) => (d?.name === name && d.instructions === text ? null : d));
      saved(result.ok, result.errors.length, "Instructions saved");
    },
  });
  const problems = save.error instanceof ApiError ? save.error.problems : [];
  const conflict =
    save.error instanceof ApiError && save.error.code === "conflict";
  // After a conflict, load the file as it is now; the stale draft is dropped.
  const reload = useMutation({
    mutationFn: () => reloadDefinition(slug),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["automations"] });
      setDraft(null);
      save.reset();
      setReloads((n) => n + 1);
    },
  });
  const run = useMutation({
    mutationFn: (name: string) => runAutomation(slug, name),
    onSuccess: async (item) => {
      await client.invalidateQueries({ queryKey: ["automations"] });
      toast({
        title: `Work item #${item.id} created`,
        description: item.title,
        tone: "ok",
      });
    },
    onError: (error) =>
      toast({
        title: "Run now failed",
        description: error.message,
        tone: "bad",
      }),
  });
  const paneOpen = Boolean(current) || creating;
  const resetSave = save.reset;
  const closePane = useCallback(() => {
    setCreating(false);
    setSelected(null);
    setDraft(null);
    resetSave();
  }, [resetSave]);
  const pane = usePane({
    phone,
    pane: creating ? "new" : current ? `automation-${current.name}` : null,
    onClose: closePane,
    from: reopened?.open && {
      scrollY: reopened.scrollY,
      focus: `automation-${reopened.open}`,
    },
  });
  usePageReturn(slug, "automations", {
    phone,
    ready: Boolean(data) && !paneOpen,
  });
  const create = () => {
    pane.leave("new-automation");
    setSelected(null);
    setDraft(null);
    save.reset();
    setCreating(true);
  };
  const select = (name: string) => {
    setCreating(false);
    if (name === selected) return;
    setSelected(name);
    setDraft(null);
    save.reset();
  };
  const enabledSwitch = (automation: Automation, label?: string) => (
    <AutomationSwitch automation={automation} toggle={toggle} label={label} />
  );
  const alert = (
    <p role="alert" className="stale-alert">
      Unable to load automations.{" "}
      <button type="button" className="ghost" onClick={() => void refetch()}>
        Retry
      </button>
    </p>
  );
  const desktopPage = () => (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-page-title font-semibold">Automations</h1>
        <button
          type="button"
          className="primary ml-auto"
          aria-expanded={creating}
          onClick={create}
        >
          New automation
        </button>
      </div>
      <p className="mb-6 text-muted">{PURPOSE}</p>
      {isError && alert}
      {!data && !isError && <p role="status">Loading automations…</p>}
      {data?.length === 0 && <p>No automations defined.</p>}
    </>
  );
  /** On a phone the list, or what stands for it; the details replace it. */
  const phonePage = () => {
    const view = automationsView({
      loaded: data !== undefined,
      failed: failure.error !== null,
      count: data?.length ?? 0,
    });
    const rows = (
      <AutomationRows
        automations={data ?? []}
        toggle={toggle}
        onOpen={(name) => {
          pane.leave(`automation-${name}`);
          select(name);
        }}
      />
    );
    return (
      <>
        <PhoneHead
          label="Automations"
          main={
            view === "loading" ? (
              <span role="status">Loading automations…</span>
            ) : (
              automationsHead(data ?? [])
            )
          }
          note={PURPOSE}
          action={
            headAction({ empty: view === "empty" }) && (
              <button
                type="button"
                id="new-automation"
                className="phone-head-pill"
                onClick={create}
              >
                <Icon name="plus" className="size-icon-sm" />
                New automation
              </button>
            )
          }
        />
        <div className="phone-body">
          {
            {
              loading: <PhoneSkeleton />,
              failed: (
                <PhoneFailure
                  title="Automations unavailable"
                  error={failure.error}
                  label="Retry"
                  trying={failure.trying}
                  onRetry={failure.retry}
                />
              ),
              empty: (
                <PhoneState
                  icon="zap"
                  title="No automations defined"
                  action={
                    <button
                      type="button"
                      id="new-automation"
                      className="primary"
                      onClick={create}
                    >
                      <Icon name="plus" className="size-icon-sm" />
                      New automation
                    </button>
                  }
                >
                  A schedule, a GitHub label or a message can create a work item
                  here.
                </PhoneState>
              ),
              stale: (
                <>
                  {alert}
                  {rows}
                </>
              ),
              list: rows,
            }[view]
          }
        </div>
      </>
    );
  };
  const runNow = (automation: Automation, className: string) => (
    <button
      type="button"
      className={className}
      disabled={!automation.enabled || run.isPending}
      aria-describedby={automation.enabled ? undefined : "run-now-disabled"}
      onClick={() =>
        automation.triggers.some((trigger) => trigger.cron)
          ? run.mutate(automation.name)
          : setNewWork(automation.name)
      }
    >
      {phone && <Icon name="play" className="size-icon-sm" />}
      {run.isPending ? "Starting…" : "Run now"}
    </button>
  );
  return (
    <section className={phone ? "phone-page" : undefined}>
      {!phone && desktopPage()}
      {phone && showList({ phone, paneOpen }) && phonePage()}
      <div className="automations-layout">
        {!phone && Boolean(data?.length) && (
          <div className="automation-table-wrap">
            <table className="automation-table">
              <caption className="sr-only">Factory automations</caption>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Trigger</th>
                  <th>Last / next</th>
                  <th>Items</th>
                  <th>On</th>
                </tr>
              </thead>
              <tbody>
                {data?.map((automation) => {
                  const schedules = automation.triggers.filter(
                    (trigger) => trigger.cron,
                  );
                  const next = nextRun(automation.triggers);
                  const last = automation.recentItems[0];
                  return (
                    <tr
                      key={automation.name}
                      data-selected={selected === automation.name}
                      onClick={() => select(automation.name)}
                    >
                      <td>
                        <button
                          type="button"
                          id={`automation-${automation.name}`}
                          className="automation-name"
                          onClick={() => select(automation.name)}
                          aria-expanded={selected === automation.name}
                        >
                          {automation.displayName}
                        </button>
                        <p className="automation-description">
                          {automation.description}
                        </p>
                      </td>
                      <td>
                        <div className="automation-triggers flex flex-wrap gap-1">
                          {automation.triggers.map((trigger) => (
                            <span
                              className="trigger-chip"
                              key={JSON.stringify(trigger)}
                            >
                              {triggerText(trigger)}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="automation-when" data-label="Last / next">
                        {schedules.length ? (
                          <>
                            {!automation.enabled && (
                              <span className="block text-muted">
                                Disabled · schedule next
                              </span>
                            )}
                            {next ? (
                              <time dateTime={next}>{utc(next)}</time>
                            ) : (
                              "No match within 5 years"
                            )}
                          </>
                        ) : last ? (
                          <>
                            <span className="block">#{last.id}</span>
                            <time dateTime={last.createdAt}>
                              {utc(last.createdAt)}
                            </time>
                          </>
                        ) : (
                          "No items yet"
                        )}
                      </td>
                      <td data-label="Items">{automation.itemCount}</td>
                      <td>{enabledSwitch(automation)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Dialog.Root
          open={paneOpen}
          modal={false}
          onOpenChange={(open) => {
            if (!open) pane.close();
          }}
        >
          {creating && (
            <Dialog.Content
              className="automation-pane"
              aria-describedby={undefined}
              onInteractOutside={(event) => event.preventDefault()}
              // On a phone the pane itself gives the focus back.
              onCloseAutoFocus={(event) => phone && event.preventDefault()}
            >
              {phone ? (
                <PhoneHead
                  label="Automations"
                  deeper
                  main={
                    <Dialog.Title asChild>
                      <span>New automation</span>
                    </Dialog.Title>
                  }
                  note="Writes a new file in automations/."
                />
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <Dialog.Title className="font-semibold">
                    New automation
                  </Dialog.Title>
                  <Dialog.Close
                    className="ghost"
                    aria-label="Close new automation"
                  >
                    Close
                  </Dialog.Close>
                </div>
              )}
              <NewAutomationForm
                slug={slug}
                onCreated={(name) => {
                  pane.returnTo(`automation-${name}`);
                  select(name);
                }}
                onCancel={() => (phone ? pane.close() : setCreating(false))}
              />
            </Dialog.Content>
          )}
          {current && !creating && (
            <Dialog.Content
              className="automation-pane"
              aria-describedby={undefined}
              onInteractOutside={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (!phone)
                  document
                    .getElementById(`automation-${current.name}`)
                    ?.focus();
              }}
            >
              {phone ? (
                <PhoneHead
                  label="Automations"
                  deeper
                  main={
                    <Dialog.Title asChild>
                      <span>{current.displayName}</span>
                    </Dialog.Title>
                  }
                  note={<AutomationFacts automation={current} />}
                  action={runNow(current, "phone-head-pill")}
                />
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <Dialog.Title className="font-semibold">
                    {current.displayName}
                  </Dialog.Title>
                  <div className="flex gap-2">
                    {/* A disabled button shows no tooltip of its own. */}
                    <span
                      title={
                        current.enabled
                          ? undefined
                          : "Disabled automations do not run. Turn it on to run it now."
                      }
                    >
                      {runNow(current, "primary")}
                    </span>
                    <Dialog.Close
                      className="ghost"
                      aria-label="Close automation details"
                    >
                      Close
                    </Dialog.Close>
                  </div>
                </div>
              )}
              {phone && (
                <div className="phone-enabled">
                  Enabled
                  {enabledSwitch(current, "Enabled")}
                </div>
              )}
              {showDisabledHint(current) && (
                <p id="run-now-disabled" className="text-meta text-muted">
                  Disabled automations do not run. Turn it on to run it now.
                </p>
              )}
              <AutomationForm
                key={`${current.name}:${reloads}`}
                slug={slug}
                automation={current}
                onSaved={(revision) =>
                  // A draft of the same file continues from the file as it is now.
                  setDraft((d) =>
                    d?.name === current.name && d.revision === current.revision
                      ? { ...d, revision }
                      : d,
                  )
                }
                onConflict={() => reload.mutate()}
              />
              <section>
                <h2 className="pane-heading">
                  <label htmlFor="automation-instructions">
                    Instructions (automation.md)
                  </label>
                </h2>
                <textarea
                  id="automation-instructions"
                  className="input agent-prompt-input w-full"
                  value={instructions}
                  rows={10}
                  spellCheck={false}
                  placeholder="No instructions."
                  disabled={!current.revision}
                  onChange={(e) =>
                    setDraft({
                      name: current.name,
                      instructions: e.target.value,
                      revision:
                        draft?.name === current.name
                          ? draft.revision
                          : current.revision,
                    })
                  }
                />
                {save.error && (
                  <div role="alert" className="banner bad mt-2">
                    <p className="flex items-start gap-2 font-semibold">
                      <Icon name="circle-alert" className="icon" />
                      {conflict
                        ? `automations/${current.name}/automation.md changed on disk since this pane was loaded. Reload to edit the new version; your unsaved changes will be discarded.`
                        : save.error.message}
                    </p>
                    {conflict && (
                      <button
                        type="button"
                        className="ghost justify-self-start"
                        disabled={reload.isPending}
                        onClick={() => reload.mutate()}
                      >
                        {reload.isPending ? "Reloading…" : "Reload"}
                      </button>
                    )}
                    {problems.length > 0 && (
                      <ul className="grid gap-1">
                        {problems.map((problem, index) => (
                          <li
                            key={problemKey(problem, index)}
                            className="problem"
                          >
                            <code>{problemLocation(problem)}</code>{" "}
                            {problem.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                {dirty && (
                  <div className="form-actions mt-2 flex justify-end gap-2">
                    <button
                      type="button"
                      className="ghost"
                      disabled={save.isPending}
                      onClick={() => {
                        setDraft(null);
                        save.reset();
                      }}
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={save.isPending}
                      onClick={() =>
                        save.mutate({
                          name: current.name,
                          text: instructions,
                          revision:
                            (draft?.name === current.name && draft.revision) ||
                            current.revision ||
                            "",
                        })
                      }
                    >
                      {save.isPending ? "Saving…" : "Save instructions"}
                    </button>
                  </div>
                )}
              </section>
              <section>
                <h2 className="pane-heading">Settings</h2>
                <dl className="automation-settings">
                  <dt>Runner</dt>
                  <dd>{current.runner ?? "Agent default"}</dd>
                  <dt>Model</dt>
                  <dd>{current.model ?? "Agent default"}</dd>
                  <dt>Idle timeout</dt>
                  <dd>
                    {current.idleTimeoutMinutes
                      ? `${current.idleTimeoutMinutes} minutes`
                      : "Agent default"}
                  </dd>
                  {/* On a phone it is the first row. */}
                  {!phone && (
                    <>
                      <dt>Enabled</dt>
                      <dd>{enabledSwitch(current, "Enabled")}</dd>
                    </>
                  )}
                </dl>
              </section>
              <section>
                <h2 className="pane-heading">Recent items</h2>
                {current.recentItems.length ? (
                  <ul className="grid gap-3">
                    {current.recentItems.map((item) => (
                      <li key={item.id}>
                        <Link
                          {...(phone
                            ? {
                                className: "recent-item",
                                to: "/f/$slug/threads",
                                params: { slug },
                                search: { item: item.id },
                                onClick: () =>
                                  leavePage(slug, "automations", {
                                    scrollY: pane.listScrollY(),
                                    open: current.name,
                                  }),
                              }
                            : {
                                className: "text-accent hover:underline",
                                to: "/items/$itemId",
                                params: { itemId: String(item.id) },
                              })}
                        >
                          #{item.id} {item.title}
                        </Link>
                        <span className="block text-meta text-muted">
                          {item.stage}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted">No items yet.</p>
                )}
              </section>
              <DeleteAutomation
                key={current.name}
                slug={slug}
                name={current.name}
                revision={current.revision}
                onDeleted={pane.close}
                onConflict={() => reload.mutate()}
              />
            </Dialog.Content>
          )}
        </Dialog.Root>
      </div>
      {newWork && (
        <NewWorkDialog
          slug={slug}
          open
          onOpenChange={(open) => {
            if (!open) setNewWork(null);
          }}
          prefill={automationPrefill(newWork)}
        />
      )}
    </section>
  );
}
