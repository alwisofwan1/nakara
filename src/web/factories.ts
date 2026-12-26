import { HARNESS_KINDS } from "../domain/harness.ts";
import { z } from "zod";

import type { Repositories } from "../db.ts";
import { MAX_ATTEMPTS } from "../db/attempts.ts";
import type { Commit } from "../definition/history.ts";
import {
  type AgentDefaultsForm,
  FACTORY_DESCRIPTION_MAX,
  type RepositoryRulesForm,
} from "../definition/write.ts";
import { SPEC_RULES, utcDay } from "../domain/policy.ts";
import type { IntakeDto } from "./automations.ts";
import { FOLDER, OWNER, REPO } from "./wizard.ts";

/** The registered factories the shell lists, oldest (the default) first. */
export function readFactories(
  repos: Pick<Repositories, "factories" | "factorySettings">,
  /** The description of the factory's applied definition, if any. */
  description: (slug: string) => string | null = () => null,
) {
  return repos.factories.factories().map((f) => ({
    slug: f.slug,
    name: f.name,
    // The channel header shows it under the name.
    description: description(f.slug),
    avatarColor: f.avatar_color,
    // The sidebar shows a Paused chip.
    paused: repos.factorySettings.pausedAt(f.id) !== null,
  }));
}
export type FactoryDto = ReturnType<typeof readFactories>[number];

/** A factory's Settings page; undefined for an unknown slug. */
export function readFactorySettings(
  repos: Pick<Repositories, "factories" | "factorySettings" | "runs">,
  slug: string,
  running: {
    /** The `owner/name` repositories of the applied definition. */
    repositories: string[];
    /** The GitHub label of the applied definition, if one is loaded. */
    label: string | null;
    /** The managed definition's latest commits, newest first. */
    history: Commit[];
    /** Where a move would archive the managed definition; null in a repository. */
    archiveDir: string | null;
    /** Where a delete saves its database snapshot. */
    backupDir: string;
    /** Whether the applied definition has a SPEC agent; null when none is loaded. */
    specAgent: boolean | null;
    /** Whether the applied definition has a VERIFY agent; null when none is loaded. */
    verifyAgent: boolean | null;
    /** factory.yaml on disk, as the Description, Agent defaults and Repositories rows edit it; null when unreadable. */
    factoryFile: {
      description: string | null;
      agentDefaults: AgentDefaultsForm;
      repositories: string[];
      /** The `verify` commands of each repository that lists any, keyed `owner/name`. */
      verify: Record<string, string[]>;
      /** Those of them whose verify is the pull request's own CI. */
      verifyOnCi: string[];
      /** The Repository Rules of each repository that has any, keyed `owner/name`; null is Nakara's default. */
      rules: Record<string, RepositoryRulesForm>;
      revision: string;
    } | null;
    /** The runners of the applied definition; a sandbox runs agents in a container. */
    runners: { name: string; sandbox: boolean }[];
    /** The reach lines a saved edit adds that wait for approval; null when none waits. */
    pendingReach: string[] | null;
    /** Where work comes from: manual intake, then the intake automations. */
    intake: IntakeDto[];
    /** Whether the Slack bridge runs, so a channel can be notified. */
    slackConnected: boolean;
  },
) {
  const { factories, factorySettings } = repos;
  const record = factories.factory(slug);
  if (!record) return undefined;
  return {
    slug: record.slug,
    name: record.name,
    avatarColor: record.avatar_color,
    foremanHandle: record.foreman_handle,
    label: running.label,
    // The first factory takes Telegram and work without a factory.
    isDefault: factories.defaultFactory().id === record.id,
    activeItems: factories.activeItems(record.id),
    backupDir: running.backupDir,
    factoryFile: running.factoryFile,
    runners: running.runners,
    pendingReach: running.pendingReach,
    intake: running.intake,
    // What new Work Items copy; null-saved limits show their default.
    limits: factorySettings.settings(record.id),
    // What the factory's Runs cost since 00:00 UTC, against limits.dailyBudget.
    dailySpendUsd: repos.runs.spentSince(record.id, utcDay(new Date()).start),
    ...pauseState(factorySettings.pausedAt(record.id)),
    // Where "something needs you" goes, and which events send it.
    notifications: {
      ...factorySettings.notifications(record.id),
      slackConnected: running.slackConnected,
    },
    definition: {
      mode: record.definition_mode,
      dir: record.definition_dir,
      repositories: running.repositories,
      history: running.history,
      archiveDir: running.archiveDir,
      // The Spec rule row warns when `always` has no spec agent to write one.
      specAgent: running.specAgent,
      // The Handoff Gate row warns when Verification passed has no verify agent to run.
      verifyAgent: running.verifyAgent,
    },
  };
}
/** Whether a factory is paused, and since when; what pause and resume return. */
export const pauseState = (pausedAt: string | null) => ({
  paused: pausedAt !== null,
  pausedAt,
});

export type FactorySettingsDto = NonNullable<
  ReturnType<typeof readFactorySettings>
>;

export const renameInput = z.object({
  name: z.string().trim().min(1, "Enter a factory name").max(200),
  avatarColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i, "avatarColor must be #rrggbb"),
});

const limit = (min: number, max: number, step: number) =>
  z
    .number()
    .min(min, `must be at least ${min}`)
    .max(max, `must be at most ${max}`)
    .multipleOf(step, `must be a multiple of ${step}`)
    .nullable()
    .optional();

/**
 * A limits edit: each key optional, null resets it to the environment default
 * (`when_asked` for the Spec rule).
 */
export const limitsInput = z.strictObject({
  budgetUsd: limit(1, 100, 0.5),
  maxReviews: limit(1, 5, 1),
  maxRevisions: limit(0, 5, 1),
  maxRuns: limit(5, 200, 1),
  attempts: limit(1, MAX_ATTEMPTS, 1),
  specRule: z.enum(SPEC_RULES).nullable().optional(),
  // The checks a factory adds to its Handoff Gate. The fixed part (pushed,
  // CI passes) has no field: no input can turn it off.
  gateReview: z.boolean().nullable().optional(),
  gateVerification: z.boolean().nullable().optional(),
  // The Daily Budget is read live, not copied: 0 is no cap, null the default.
  dailyBudgetUsd: limit(0, 1000, 0.5),
  // Read live too: it is the Operator's own permission, not a limit of the item.
  adminMerge: z.boolean().nullable().optional(),
  // The rules check: what one may cost, and its model (null: the Foreman's).
  rulesCheckUsd: limit(0.5, 20, 0.5),
  rulesCheckModel: z
    .strictObject({
      harness: z.enum(HARNESS_KINDS),
      model: z.string().trim().min(1).max(200).nullable(),
      effort: z
        .string()
        .regex(/^[a-z]{1,20}$/)
        .nullable(),
    })
    .nullable()
    .optional(),
});

/** What Settings needs of the Slack bridge: a channel name as Slack's channel ID. */
export interface SlackChannels {
  resolveChannel(channel: string): Promise<string>;
}

/** A Slack channel as the Operator types it: "#name", or a channel ID. */
const SLACK_CHANNEL = /^#?[A-Za-z0-9._-]{1,80}$/;

/**
 * A notifications edit: each key optional. An empty or null channel sends
 * nothing; a null switch turns the event back on (the default).
 */
export const notificationsInput = z.strictObject({
  slackChannel: z
    .string()
    .trim()
    .refine(
      (v) => v === "" || SLACK_CHANNEL.test(v),
      "Enter a Slack channel such as #releases",
    )
    .nullable()
    .optional(),
  approvals: z.boolean().nullable().optional(),
  handoff: z.boolean().nullable().optional(),
  paused: z.boolean().nullable().optional(),
});

/**
 * A factory.yaml edit from Settings; an omitted key keeps its value, an empty
 * description removes the key. agentDefaults takes the ranges of the agent
 * editor; the loader validates the values (harness, runner, idle timeout).
 */
export const factoryFileInput = z
  .strictObject({
    revision: z.string().regex(/^[0-9a-f]{64}$/),
    description: z
      .string()
      .trim()
      .max(
        FACTORY_DESCRIPTION_MAX,
        `must be at most ${FACTORY_DESCRIPTION_MAX} characters`,
      )
      .nullable()
      .optional(),
    agentDefaults: z
      .strictObject({
        harness: z.string().trim().min(1).max(100).nullable().optional(),
        model: z.string().trim().min(1).max(200).nullable().optional(),
        effort: z
          .string()
          .regex(/^[a-z]{1,20}$/, "Effort is a lowercase word such as high")
          .nullable()
          .optional(),
        runner: z.string().trim().min(1).max(100).nullable().optional(),
        idleTimeoutMinutes: z.number().int().nullable().optional(),
      })
      .optional(),
    repositories: z
      .strictObject({
        add: z
          .array(
            z.strictObject({
              owner: z
                .string()
                .regex(OWNER, "owner must be a GitHub user or organization"),
              name: z
                .string()
                .max(100)
                .regex(
                  /^(?!\.\.?$)[A-Za-z0-9._-]+$/,
                  "name must be a GitHub repository name",
                ),
            }),
          )
          .max(20)
          .optional(),
        remove: z
          .array(z.string().max(200).regex(REPO, "remove takes owner/name"))
          .max(20)
          .optional(),
        // The loader checks what each rule may be, as for a hand-written file.
        rules: z
          .array(
            z.strictObject({
              repo: z.string().max(200).regex(REPO, "repo must be owner/name"),
              baseBranch: z
                .string()
                .trim()
                .min(1)
                .max(200)
                .nullable()
                .optional(),
              branchName: z
                .string()
                .trim()
                .min(1)
                .max(150)
                .nullable()
                .optional(),
              meta: z.boolean().optional(),
              setup: z
                .array(z.string().trim().min(1).max(1000))
                .max(20)
                .nullable()
                .optional(),
            }),
          )
          .max(20)
          .optional(),
      })
      .optional(),
  })
  .refine(
    (edit) =>
      edit.description !== undefined ||
      edit.agentDefaults !== undefined ||
      edit.repositories !== undefined,
    "Send a description, agentDefaults or repositories",
  );

export const moveInput = z.object({
  repo: z.string().regex(REPO, "repo must be owner/name"),
  folder: z
    .string()
    .max(200)
    .regex(FOLDER, "folder must be a relative path such as factory"),
});
