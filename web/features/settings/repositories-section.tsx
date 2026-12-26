import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";

import { useToast } from "../../app/toast";
import { ApiError, factorySettingsQuery, saveFactoryFile } from "../../lib/api";
import { problemKey } from "../../lib/format";
import type { RevisionQueue } from "./agent-defaults";
import {
  parseRepo,
  type RepoChange,
  type RepoRules,
  refusedAt,
  repoOf,
  repoRows,
  metaOf,
  type RuleInputs,
  rulesFrom,
  withRules,
} from "./repositories";

/**
 * The repositories of factory.yaml: one row each with a remove button, and an
 * "Add repository" input. Each change saves at once, with the revision the
 * last save returned; a refused one shows its reason where it was made.
 */
export function RepositoriesSection({
  slug,
  file,
  pendingReach,
  queue,
}: {
  slug: string;
  file: {
    repositories: string[];
    /** The `verify` commands of each repository that lists any, keyed `owner/name`. */
    verify?: Record<string, string[]>;
    verifyOnCi?: string[];
    /** The rules of each repository that has any, keyed `owner/name`. */
    rules?: Record<string, RepoRules>;
    revision: string;
  };
  /** What a saved edit adds to agents' reach, waiting for approval; null when nothing waits. */
  pendingReach: string[] | null;
  /** The page's one queue of factory.yaml saves. */
  queue: RevisionQueue;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [input, setInput] = useState("");
  const parsed = parseRepo(input, file.repositories);
  const save = useMutation({
    mutationFn: (change: RepoChange) =>
      queue.run((revision) =>
        saveFactoryFile(slug, {
          revision,
          repositories:
            "add" in change
              ? { add: [change.add] }
              : "remove" in change
                ? { remove: [change.remove] }
                : { rules: [change.rules] },
        }),
      ),
    onSuccess: (result, change) => {
      const repo = repoOf(change);
      client.setQueryData(factorySettingsQuery(slug).queryKey, (current) =>
        current?.factoryFile
          ? {
              ...current,
              factoryFile: {
                ...current.factoryFile,
                repositories:
                  "add" in change
                    ? [...current.factoryFile.repositories, repo]
                    : "remove" in change
                      ? current.factoryFile.repositories.filter(
                          (r) => r !== repo,
                        )
                      : current.factoryFile.repositories,
                ...("rules" in change && {
                  rules: withRules(current.factoryFile.rules, change.rules),
                }),
                revision: result.revision,
              },
            }
          : current,
      );
      if ("add" in change) setInput("");
      void client.invalidateQueries({ queryKey: ["definition"] });
      void client.invalidateQueries({
        queryKey: factorySettingsQuery(slug).queryKey,
      });
      toast(
        result.ok
          ? {
              title:
                "add" in change
                  ? "Repository added"
                  : "remove" in change
                    ? "Repository removed"
                    : "Repository rules saved",
              description:
                "add" in change
                  ? `New Work Items can target ${repo}.`
                  : "remove" in change
                    ? `New Work Items can no longer target ${repo}.`
                    : `Work Items that start from now on follow them in ${repo}.`,
              tone: "ok",
            }
          : result.errors.some((e) =>
                e.message.includes("waits for your approval"),
              )
            ? {
                title: "Saved; the new repository waits for approval",
                description:
                  "Approve it on the Definition page. The last approved definition is still running.",
                tone: "bad",
              }
            : {
                title: "Saved, but the reload failed",
                description: "The last valid definition is still running.",
                tone: "bad",
              },
      );
    },
  });
  const failed = save.error ? save.variables : undefined;
  /** The refusal of the last save, shown under the row or input it came from. */
  const refusal = (place: "add" | string) =>
    save.error && refusedAt(failed, place) ? (
      <Refusal error={save.error} />
    ) : null;
  const add = () => {
    if (parsed && "repo" in parsed) save.mutate({ add: parsed.repo });
  };

  const meta = metaOf(file.rules);

  return (
    <section className="box" aria-labelledby="settings-repositories">
      <h2 id="settings-repositories" className="box-row font-semibold">
        Repositories
      </h2>
      <div className="box-row">
        <p className="text-muted">
          A repository belongs to one factory. Each Work Item targets one of
          these.
        </p>
      </div>
      {(file.repositories.length > 1 || meta) && (
        <div className="box-row grid gap-1">
          <label htmlFor="settings-meta-repository" className="field-label">
            Meta Repository
          </label>
          <select
            id="settings-meta-repository"
            className="input"
            value={meta ?? ""}
            disabled={save.isPending}
            onChange={(event) => {
              const chosen = event.target.value;
              const repo = chosen || meta;
              if (repo) save.mutate({ rules: { repo, meta: Boolean(chosen) } });
            }}
          >
            <option value="">None: repositories side by side</option>
            {file.repositories.map((repo) => (
              <option key={repo} value={repo}>
                {repo}
              </option>
            ))}
          </select>
          <p className="text-meta text-muted">
            The one that holds the project's instructions. The others are cloned
            inside it, and agents that do the work start there. Its hooks do not
            run. It applies to Work Items that start from now on.
          </p>
          {save.error &&
            failed &&
            "rules" in failed &&
            failed.rules.meta !== undefined && <Refusal error={save.error} />}
        </div>
      )}
      <ul aria-label="Repositories" className="grid border-t-0">
        {repoRows(file.repositories, pendingReach, file.verify, file.rules).map(
          (row) => (
            <li key={row.repo} className="box-row grid gap-1">
              <div className="flex flex-wrap items-center gap-3">
                <code className="flex-1">{row.repo}</code>
                {row.pending && (
                  <span className="chip text-attn">
                    Waits for approval on the{" "}
                    <Link
                      to="/f/$slug/definition"
                      params={{ slug }}
                      className="underline"
                    >
                      Definition page
                    </Link>
                  </span>
                )}
                <button
                  type="button"
                  className="ghost"
                  aria-label={`Remove ${row.repo}`}
                  title={
                    row.removable
                      ? undefined
                      : "A factory needs at least one repository"
                  }
                  disabled={!row.removable || save.isPending}
                  onClick={() => save.mutate({ remove: row.repo })}
                >
                  Remove
                </button>
              </div>
              {!row.removable && (
                <p className="text-meta text-muted">
                  A factory keeps at least one repository; add another before
                  removing this one.
                </p>
              )}
              {row.verify.length > 0 && (
                <div className="grid gap-1">
                  <p className="text-meta text-muted">
                    {file.verifyOnCi?.includes(row.repo)
                      ? "Verify: Nakara waits for the pull request's CI after each implementation run. It runs these only when CI gives no answer."
                      : "Verify: Nakara runs these on the PR head after each implementation run, in order, and stops at the first failure."}{" "}
                    Edit them in factory.yaml.
                  </p>
                  <ol
                    aria-label={`Verify commands of ${row.repo}`}
                    className="grid gap-1 text-meta"
                  >
                    {row.verify.map((command, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: The same command may run twice; the list is read-only.
                      <li key={index}>
                        <code>{command}</code>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              <RulesForm
                key={JSON.stringify(row.rules)}
                repo={row.repo}
                rules={row.rules}
                saving={save.isPending}
                onSave={(rules) =>
                  save.mutate({ rules: { repo: row.repo, ...rules } })
                }
              />
              {refusal(row.repo)}
            </li>
          ),
        )}
      </ul>
      <form
        className="box-row grid gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <label htmlFor="settings-add-repository" className="field-label">
          Add repository
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="settings-add-repository"
            className="input flex-1"
            placeholder="owner/name"
            autoComplete="off"
            spellCheck={false}
            value={input}
            aria-invalid={Boolean(parsed && "error" in parsed)}
            onChange={(event) => {
              setInput(event.target.value);
              if (refusedAt(failed, "add")) save.reset();
            }}
          />
          <button
            type="submit"
            className="ghost"
            disabled={!parsed || "error" in parsed || save.isPending}
          >
            {save.isPending && save.variables && "add" in save.variables
              ? "Adding…"
              : "Add repository"}
          </button>
        </div>
        {parsed && "error" in parsed && (
          <p className="form-error" role="alert">
            {parsed.error}
          </p>
        )}
        {refusal("add")}
        <p className="text-meta text-muted">
          Nakara checks that the agent token can push to it. A new repository
          widens what agents reach, so it waits for your approval.
        </p>
      </form>
    </section>
  );
}

/** Where work in one repository starts, how its branches are named and how a clone is set up. */
function RulesForm({
  repo,
  rules,
  saving,
  onSave,
}: {
  repo: string;
  rules: RepoRules;
  saving: boolean;
  onSave: (rules: RuleInputs) => void;
}) {
  const id = useId();
  const [base, setBase] = useState(rules.baseBranch ?? "");
  const [name, setName] = useState(rules.branchName ?? "");
  const [setup, setSetup] = useState(rules.setup?.join("\n") ?? "");
  const typed = rulesFrom(base, name, setup);
  // An empty list, which factory.yaml may have, shows as blank and stays.
  const next =
    typed.setup === null && rules.setup?.length === 0
      ? { ...typed, setup: rules.setup }
      : typed;
  const changed =
    next.baseBranch !== rules.baseBranch ||
    next.branchName !== rules.branchName ||
    next.setup?.join("\n") !== rules.setup?.join("\n");
  return (
    <form
      aria-label={`Rules of ${repo}`}
      className="grid gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) onSave(next);
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-56 flex-1 gap-1">
          <label htmlFor={`${id}-base`} className="field-label">
            Base branch
          </label>
          <input
            id={`${id}-base`}
            className="input"
            placeholder="GitHub's default branch"
            autoComplete="off"
            spellCheck={false}
            value={base}
            onChange={(event) => setBase(event.target.value)}
          />
        </div>
        <div className="grid min-w-56 flex-1 gap-1">
          <label htmlFor={`${id}-name`} className="field-label">
            Branch name
          </label>
          <input
            id={`${id}-name`}
            className="input"
            placeholder="nakara/{id}-{title}"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-help`}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      </div>
      <p id={`${id}-help`} className="text-meta text-muted">
        Work starts from the base branch, and pull requests must target it. A
        name such as <code>{"{type:feat|fix}/{ticket}-{title}"}</code> lets the
        Foreman choose the type, and asks you for the ticket when the request
        does not name one.
      </p>
      <label htmlFor={`${id}-setup`} className="field-label">
        Setup
      </label>
      <textarea
        id={`${id}-setup`}
        className="input font-mono"
        rows={2}
        placeholder="The runner's setup commands"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={`${id}-setup-help`}
        value={setup}
        onChange={(event) => setSetup(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <p
          id={`${id}-setup-help`}
          className="min-w-56 flex-1 text-meta text-muted"
        >
          One command per line, run once in each new clone. The runner's image
          needs their tools, and its egress the sites they download from.
        </p>
        <button type="submit" className="ghost" disabled={!changed || saving}>
          Save rules
        </button>
      </div>
    </form>
  );
}

/** Why a save was refused: the server's reasons, without their `repositories:` prefix. */
function Refusal({ error }: { error: Error }) {
  const problems = error instanceof ApiError ? error.problems : [];
  return (
    <div role="alert" className="grid gap-1">
      {problems.length ? (
        problems.map((problem, index) => (
          <p key={problemKey(problem, index)} className="form-error">
            {problem.message.replace(/^repositories: /, "")}
          </p>
        ))
      ) : (
        <p className="form-error">{error.message}</p>
      )}
    </div>
  );
}
