import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MAX_ATTEMPTS } from "../db/attempts.ts";
import type { Store, WorkItem } from "../db.ts";
import type { Definition } from "../definition/load.ts";
import {
  SpecRequestRefused,
  type SpecRule,
  specRequestRefused,
} from "../domain/policy.ts";
import { run } from "../runner/workspace.ts";

export const DEFAULT_REQUESTER = "operator";

export interface NewWorkOptionsDto {
  /** False while no valid factory definition is loaded; nothing can be created. */
  ready: boolean;
  /** The label that sends a GitHub issue to this factory. */
  issueLabel: string | null;
  repositories: string[];
  automations: { name: string; label: string }[];
  defaults: {
    automation: string | null;
    budgetUsd: number;
    requester: string;
    /** Best-of-N attempts of the first implement (#23), the factory's setting. */
    attempts: number;
  };
  requesters: string[];
  /** The factory's Spec rule: the form offers "Write a Spec first" only under `when_asked`. */
  specRule: SpecRule;
}

const manualAutomation = (definition: Definition | undefined) =>
  definition?.automations.find(
    (a) =>
      a.frontmatter.enabled &&
      a.frontmatter.triggers.some(
        (t) => t.provider === "nakara" && t.event === "manual",
      ),
  );

/** Choices and defaults for the New work form. Read-only. */
export function readNewWorkOptions(
  store: Store,
  definition: Definition | undefined,
  /** The factory whose Budget per Work Item the form starts from; the default budget without one. */
  factoryId?: number,
): NewWorkOptionsDto {
  const requesters = new Set([DEFAULT_REQUESTER, ...store.requesters()]);
  const settings =
    factoryId === undefined
      ? undefined
      : store.repos.factorySettings.settings(factoryId);
  return {
    ready: Boolean(definition),
    issueLabel: definition?.label ?? null,
    repositories:
      definition?.factory.repositories.map((r) => `${r.owner}/${r.name}`) ?? [],
    automations: (definition?.automations ?? [])
      .filter((a) => a.frontmatter.enabled)
      .map((a) => ({
        name: a.name,
        label: a.frontmatter.displayName || a.name,
      })),
    defaults: {
      automation: manualAutomation(definition)?.name ?? null,
      budgetUsd: settings?.budgetUsd ?? store.defaultBudgetUsd,
      requester: DEFAULT_REQUESTER,
      attempts: settings?.attempts ?? 1,
    },
    requesters: [...requesters],
    specRule: settings?.specRule ?? "when_asked",
  };
}

export const ISSUE_URL =
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/?$/;

export const newWorkInput = z
  .object({
    title: z.string().trim().max(200).default(""),
    request: z.string().trim().default(""),
    issueUrl: z
      .string()
      .trim()
      .regex(
        ISSUE_URL,
        "Use a GitHub issue URL like https://github.com/owner/repo/issues/1",
      )
      .or(z.literal(""))
      .default(""),
    repo: z.string().nullable().default(null),
    automation: z.string().nullable().default(null),
    budgetUsd: z
      .number()
      .positive("The budget must be more than $0.")
      .max(10_000),
    requester: z.string().trim().min(1, "The requester is required.").max(100),
    /** Ask for a Spec before code; only a `when_asked` factory accepts it. */
    spec: z.boolean().default(false),
    /** Best-of-N attempts of the first implement (#23); the factory's when omitted. */
    attempts: z.number().int().min(1).max(MAX_ATTEMPTS).optional(),
  })
  .refine((v) => v.issueUrl || (v.title && v.request), {
    message: "Enter a title and a request, or a GitHub issue URL to import.",
  });
export type NewWorkInput = z.infer<typeof newWorkInput>;

export interface GithubIssue {
  title: string;
  body: string;
  url: string;
}
export type FetchIssue = (url: string) => Promise<GithubIssue>;

export const fetchGithubIssue: FetchIssue = async (url) =>
  JSON.parse(
    await run(
      "gh",
      ["issue", "view", url, "--json", "title,body,url"],
      undefined,
      60_000,
    ),
  );

type RefusalCode = "invalid" | "policy" | "conflict" | "github";

export type NewWorkResult =
  | { ok: true; item: WorkItem }
  | {
      ok: false;
      status: 400 | 409 | 502;
      error: { code: RefusalCode; message: string };
    };

const refuse = (
  status: 400 | 409 | 502,
  code: RefusalCode,
  message: string,
): NewWorkResult => ({ ok: false, status, error: { code, message } });

/** Validate the choices against the loaded definition, import the issue if one is given, and create the item. */
export async function createNewWork(
  factory: {
    store: Store;
    definition: Definition | undefined;
    /** The factory's record; the first factory's settings apply without one. */
    record?: { id: number } | undefined;
    createWorkItem: (
      input: Parameters<Store["createItem"]>[0],
      received?: { conversation?: string },
    ) => WorkItem;
  },
  input: NewWorkInput,
  fetchIssue: FetchIssue,
  /**
   * Made from a Conversation (#145): its intake, and the link kept on the
   * item; and, when linked (#148, #46), the Work Items it waits for and the
   * first one of its offer.
   */
  from?: {
    conversationId: number;
    waitsFor?: number[];
    linkGroup?: number;
    transcript?: string;
  },
  /** Made through /mcp (#242): the intake `mcp`, with the token's name. */
  via?: { token: string },
): Promise<NewWorkResult> {
  const options = readNewWorkOptions(
    factory.store,
    factory.definition,
    factory.record?.id ?? factory.store.repos.factories.defaultFactory().id,
  );
  if (!options.ready)
    return refuse(409, "policy", "No valid factory definition is loaded.");
  if (input.spec && options.specRule !== "when_asked")
    return refuse(400, "invalid", specRequestRefused(options.specRule));
  if (input.repo && !options.repositories.includes(input.repo))
    return refuse(
      409,
      "policy",
      `${input.repo} is not a repository of this factory.`,
    );
  if (
    input.automation &&
    !options.automations.some((a) => a.name === input.automation)
  )
    return refuse(
      409,
      "policy",
      `${input.automation} is not an enabled automation.`,
    );
  const common = {
    requester: input.requester,
    automation: input.automation,
    budgetUsd: input.budgetUsd,
    specRequested: input.spec,
    ...(input.attempts !== undefined && { attempts: input.attempts }),
  };
  const match = ISSUE_URL.exec(input.issueUrl);
  if (!match)
    return {
      ok: true,
      item: factory.createWorkItem(
        {
          ...common,
          title: input.title,
          request: input.request,
          source: from ? "conversation" : via ? "mcp" : "manual",
          // source_ref is UNIQUE: the token's name, then a nonce per item.
          ...(via &&
            !from && {
              sourceRef: `mcp:${via.token}:${randomUUID().slice(0, 8)}`,
            }),
          conversationId: from?.conversationId ?? null,
          waitsFor: from?.waitsFor,
          linkGroup: from?.linkGroup,
          repo: input.repo,
        },
        { conversation: from?.transcript },
      ),
    };

  const [, urlRepo = "", number] = match;
  // GitHub names are case-insensitive; keep the factory's spelling so the poller dedupes.
  const repo = options.repositories.find(
    (r) => r.toLowerCase() === urlRepo.toLowerCase(),
  );
  if (!repo)
    return refuse(
      409,
      "policy",
      `${urlRepo} is not a repository of this factory.`,
    );
  if (input.repo && input.repo !== repo)
    return refuse(
      409,
      "policy",
      `The issue belongs to ${repo}, not ${input.repo}.`,
    );
  const sourceRef = `github:${repo}#${number}`;
  const duplicate = (...urls: string[]) => {
    const existing =
      factory.store.itemBySourceRef(sourceRef) ??
      urls.map((u) => factory.store.itemByIssueUrl(u)).find(Boolean);
    return existing
      ? refuse(
          409,
          "conflict",
          `This issue is already work item #${existing.id}.`,
        )
      : null;
  };
  const canonicalUrl = `https://github.com/${repo}/issues/${number}`;
  const before = duplicate(canonicalUrl);
  if (before) return before;
  let issue: GithubIssue;
  try {
    issue = await fetchIssue(input.issueUrl);
  } catch (error) {
    return refuse(
      502,
      "github",
      `Could not read the issue: ${String(error).slice(0, 300)}`,
    );
  }
  // The poller may have imported the issue while gh was running.
  const after = duplicate(canonicalUrl, issue.url);
  if (after) return after;
  try {
    return {
      ok: true,
      item: factory.createWorkItem({
        ...common,
        title: issue.title,
        request: issue.body || issue.title,
        source: "github",
        sourceRef,
        sourceUrl: issue.url,
        issueUrl: issue.url,
        repo,
      }),
    };
  } catch (error) {
    // The factory's Spec rule may have changed while gh was running.
    if (error instanceof SpecRequestRefused)
      return refuse(400, "invalid", error.message);
    // source_ref is UNIQUE: a concurrent import won between the check and the insert.
    const raced = duplicate(canonicalUrl, issue.url);
    if (raced) return raced;
    throw error;
  }
}
