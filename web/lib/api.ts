import {
  type EnsureQueryDataOptions,
  infiniteQueryOptions,
  type QueryClient,
  type QueryKey,
  queryOptions,
} from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import {
  type ClientResponse,
  hc,
  type InferRequestType,
  type parseResponse,
} from "hono/client";
import type {
  AppType,
  ConversationFileDto,
  DeleteArchivedDto,
  DeletePreviewDto,
  RunStatus,
  ListedHarness,
} from "../../src/web/api.ts";
import { factories, serverUrl } from "../app/runtime";

const client = hc<AppType>(serverUrl("/api"));
/** The routes of one factory, under /api/f/<slug>/. */
const factoryApi = client.f[":slug"];

export interface ApiProblem {
  path: string;
  line: number | null;
  message: string;
}
export class ApiError extends Error {
  code = "";
  /** Definition problems behind a refused edit. */
  problems: ApiProblem[] = [];
}
/** A page loader's data; a 404 from the server shows the Page not found page. */
export const loadPage = <T, K extends QueryKey>(
  queryClient: QueryClient,
  options: EnsureQueryDataOptions<T, Error, T, K>,
) =>
  queryClient.ensureQueryData(options).catch((error: unknown) => {
    throw error instanceof ApiError && error.code === "not_found"
      ? notFound()
      : error;
  });
const failure = async (response: Response, fallback: string) => {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string; problems?: ApiProblem[] };
  } | null;
  const error = new ApiError(body?.error?.message ?? fallback);
  error.code = body?.error?.code ?? "";
  error.problems = body?.error?.problems ?? [];
  return error;
};

/**
 * The JSON of a 2xx response, typed as Hono's parseResponse types it; anything
 * else throws an ApiError, with `fallback` as the message if the server gave none.
 */
async function body<R extends ClientResponse<unknown>>(
  request: Promise<R>,
  fallback: string,
): ReturnType<typeof parseResponse<R>> {
  const response = await request;
  if (!response.ok) throw await failure(response as Response, fallback);
  return response.json() as never;
}

export const statusQuery = queryOptions({
  queryKey: ["status"],
  queryFn: () => body(client.status.$get(), "Unable to load status"),
});

export const setupQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: () => body(client.setup.$get(), "Unable to load the setup checks"),
});

/** The settings of this Nakara, which span factories; the Settings page. */
export const instanceSettingsQuery = queryOptions({
  queryKey: ["settings"],
  queryFn: () => body(client.settings.$get(), "Unable to load the settings"),
});

/** Nakara's GitHub App, its installations and the repositories it covers (#187). */
export const githubAppQuery = queryOptions({
  queryKey: ["github-app"],
  queryFn: () =>
    body(client["github-app"].$get(), "Unable to read the GitHub App"),
});

/** The manifest form to post to GitHub, for a personal account or an organization. */
export const githubAppManifest = (organization: string | null) =>
  body(
    client["github-app"].manifest.$post({ json: { organization } }),
    "Unable to start the GitHub App",
  );

/** Turns GitHub webhooks on or off: on points the App's webhook at Nakara (#187). */
export const setGithubWebhooks = (on: boolean) =>
  body(
    client["github-app"].webhooks.$put({ json: { on } }),
    on ? "Unable to turn webhooks on" : "Unable to turn webhooks off",
  );

/** Polls GitHub now: the status bar's Retry (#178). */
export const pollGithub = () =>
  body(client.github.poll.$post(), "Unable to poll GitHub");

/** Saves how many agent runs start at once; null returns to NAKARA_CONCURRENCY. */
export const saveConcurrency = (concurrency: number | null) =>
  body(
    client.settings.concurrency.$put({ json: { concurrency } }),
    "Unable to save the concurrency",
  );

/** After how many idle days a Conversation is archived (#183); null: the default. */
export const saveArchiveDays = (days: number | null) =>
  body(
    client.settings["conversation-archive-days"].$put({ json: { days } }),
    "Unable to save the archive setting",
  );

/** The Access Tokens clients use on /mcp, and the URL they reach it at (#242). */
export const accessTokensQuery = queryOptions({
  queryKey: ["access-tokens"],
  queryFn: () =>
    body(client["access-tokens"].$get(), "Unable to load the access tokens"),
});

export type NewAccessToken = InferRequestType<
  (typeof client)["access-tokens"]["$post"]
>["json"];

/** Makes an Access Token; the answer carries its value, the only time it is shown. */
export const createAccessToken = (json: NewAccessToken) =>
  body(
    client["access-tokens"].$post({ json }),
    "Unable to make the access token",
  );

/** Revokes an Access Token: its next call on /mcp is refused. */
export const revokeAccessToken = (id: number) =>
  body(
    client["access-tokens"][":id"].$delete({ param: { id: String(id) } }),
    "Unable to revoke the access token",
  );

/** Whether each harness's login works, and Codex's device login (#88). */
export const harnessLoginsQuery = queryOptions({
  queryKey: ["harness-logins"],
  queryFn: () =>
    body(client["harness-logins"].$get(), "Unable to load the harness logins"),
});

/** Starts Codex's device login, or returns the one running. */
export const startCodexLogin = () =>
  body(
    client["harness-logins"].codex.$post(),
    "Unable to start the Codex login",
  );

export const cancelCodexLogin = () =>
  body(
    client["harness-logins"].codex.$delete(),
    "Unable to cancel the Codex login",
  );

/** Starts pi's login for a provider, or returns the one running (#193). */
export const startPiLogin = (provider: string) =>
  body(
    client["harness-logins"].pi.$post({ json: { provider } }),
    "Unable to start the Pi login",
  );

/** The code the provider's sign-in page showed, for pi waiting on it. */
export const submitPiLoginCode = (code: string) =>
  body(
    client["harness-logins"].pi.code.$post({ json: { code } }),
    "Unable to send the code to Pi",
  );

export const cancelPiLogin = () =>
  body(client["harness-logins"].pi.$delete(), "Unable to cancel the Pi login");

export const verifyToken = (token: "agent" | "foreman") =>
  body(
    client.setup.verify.$post({ json: { token } }),
    "Unable to verify the token",
  );

export const definitionQuery = (slug: string) =>
  queryOptions({
    queryKey: ["definition", slug],
    queryFn: () =>
      body(
        factoryApi.definition.$get({ param: { slug } }),
        "Unable to load the definition",
      ),
  });
export const activityQuery = (slug: string) =>
  queryOptions({
    queryKey: ["items", { factory: slug }],
    queryFn: () =>
      body(
        factoryApi.items.$get({ param: { slug } }),
        "Unable to load activity",
      ),
  });

export const blueprintQuery = (slug: string) =>
  queryOptions({
    queryKey: ["blueprint", slug],
    queryFn: () =>
      body(
        factoryApi.blueprint.$get({ param: { slug } }),
        "Unable to load the blueprint",
      ),
  });

export const validateDefinition = (slug: string) =>
  body(
    factoryApi.definition.validate.$post({ param: { slug } }),
    "Unable to validate the definition",
  );

export const reloadDefinition = (slug: string) =>
  body(
    factoryApi.definition.reload.$post({ param: { slug } }),
    "Unable to reload the definition",
  );

/** A factory's MCP servers, its Connectors and the catalog (#188). */
export const connectorsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["connectors", slug],
    queryFn: () =>
      body(
        factoryApi.connectors.$get({ param: { slug } }),
        "Unable to load the connectors",
      ),
  });

export type ConnectorPut = Parameters<
  (typeof factoryApi.connectors)[":name"]["$put"]
>[0]["json"];

/** Add or change one server of factory.yaml; a widening waits for approval. */
export const saveConnector = (slug: string, name: string, json: ConnectorPut) =>
  body(
    factoryApi.connectors[":name"].$put({ param: { slug, name }, json }),
    "Unable to save the connector",
  );

/** Hides a failing Connector's Inbox card until it recovers and fails again (#243). */
export const dismissConnectorAlert = (factory: string, name: string) =>
  body(
    client.inbox.connectors[":factory"][":name"].dismiss.$post({
      param: { factory, name },
    }),
    "Unable to dismiss",
  );

/** Hides the Inbox card of proposed rules until another is proposed. */
export const dismissRules = (factory: string, last: number) =>
  body(
    client.inbox.rules[":factory"].dismiss.$post({
      param: { factory },
      json: { last },
    }),
    "Unable to dismiss the proposed rules",
  );

/** Tests a Connector as factory.yaml has it, in the Foreman's sandbox (#243); kept as its last read. */
export const testConnector = (slug: string, name: string) =>
  body(
    factoryApi.connectors[":name"].test.$post({ param: { slug, name } }),
    "Unable to test the connector",
  );

/** Begins an OAuth sign-in (#243): where the browser goes to consent. */
export const signInConnector = (slug: string, name: string) =>
  body(
    factoryApi.connectors[":name"].oauth.$post({ param: { slug, name } }),
    "Unable to start the sign-in",
  );

/** Signs a Connector out: revoked at the vendor where it can, and forgotten. */
export const signOutConnector = (slug: string, name: string) =>
  body(
    factoryApi.connectors[":name"]["sign-out"].$post({ param: { slug, name } }),
    "Unable to sign out",
  );

export type ConnectorDraft = Parameters<
  (typeof factoryApi.connectors)["test"]["$post"]
>[0]["json"];

/** Tests a Connector the add form drafts, before it is saved (#243). */
export const testConnectorDraft = (slug: string, json: ConnectorDraft) =>
  body(
    factoryApi.connectors.test.$post({ param: { slug }, json }),
    "Unable to test the connector",
  );

/** Secret names, whether each is set, when, and what uses it; never a value (#243). */
export const secretsQuery = queryOptions({
  queryKey: ["secrets"],
  queryFn: () => body(client.secrets.$get(), "Unable to load the secrets"),
});

/** Writes a secret's value into the secrets file; the answer never carries it. */
export const saveSecret = (name: string, value: string) =>
  body(
    client.secrets[":name"].$put({ param: { name }, json: { value } }),
    `Unable to save ${name}`,
  );

/** Takes a secret out of the secrets file, if nothing refers to it. */
export const removeSecret = (name: string) =>
  body(
    client.secrets[":name"].$delete({ param: { name } }),
    `Unable to remove ${name}`,
  );

export const removeConnector = (slug: string, name: string, revision: string) =>
  body(
    factoryApi.connectors[":name"].$delete({
      param: { slug, name },
      json: { revision },
    }),
    "Unable to remove the connector",
  );

/** Every factory's Connectors and the catalog, for Home (#188). */
/** Searches the MCP Registry from the host (#243, slice 4). */
export const searchMcpRegistry = (q: string) =>
  body(
    client.connectors.registry.$get({ query: { q } }),
    "Unable to search the MCP Registry",
  );

export const homeConnectorsQuery = queryOptions({
  queryKey: ["connectors", "home"],
  queryFn: () =>
    body(client.connectors.$get(), "Unable to load the connectors"),
});

export type HomeConnectorPut = Parameters<
  (typeof client.connectors)[":name"]["$put"]
>[0]["json"];

/** Add or change one server in several factories' factory.yaml; each waits for its own approval. */
export const saveHomeConnector = (name: string, json: HomeConnectorPut) =>
  body(
    client.connectors[":name"].$put({ param: { name }, json }),
    "Unable to save the connector",
  );

export const decideReach = (
  slug: string,
  approve: boolean,
): Promise<{ ok: boolean }> =>
  approve
    ? body(
        factoryApi.definition.reach.approve.$post({ param: { slug } }),
        "Unable to approve",
      )
    : body(
        factoryApi.definition.reach.reject.$post({ param: { slug } }),
        "Unable to reject",
      );

export const runQuery = (id: number) =>
  queryOptions({
    queryKey: ["runs", id],
    queryFn: () =>
      body(
        client.runs[":id"].$get({ param: { id: String(id) } }),
        "Unable to load the run",
      ),
  });

export const runDiffQuery = (id: number) =>
  queryOptions({
    // Not under "runs": change events must not re-snapshot a live worktree.
    queryKey: ["run-diff", id],
    queryFn: () =>
      body(
        client.runs[":id"].diff.$get({ param: { id: String(id) } }),
        "Unable to load the diff",
      ),
  });

export const queueFollowUp = (id: number, message: string) =>
  body(
    client.runs[":id"]["follow-up"].$post({
      param: { id: String(id) },
      json: { message },
    }),
    "Unable to queue the follow-up",
  );

export const stopRun = (id: number) =>
  body(
    client.runs[":id"].stop.$post({ param: { id: String(id) } }),
    "Unable to stop the run",
  );

/** Needs-you items of every factory, or of the one with this slug. */
export const inboxQuery = (factory?: string) =>
  queryOptions({
    queryKey: ["inbox", { factory }],
    queryFn: () =>
      body(
        client.inbox.$get({ query: factory ? { factory } : {} }),
        "Unable to load the inbox",
      ),
  });

export const newWorkQuery = (slug: string) =>
  queryOptions({
    queryKey: ["new-work", slug],
    queryFn: () =>
      body(
        factoryApi["new-work"].$get({ param: { slug } }),
        "Unable to load the form",
      ),
  });

export type NewWork = InferRequestType<typeof factoryApi.items.$post>["json"];
/** Creates a work item in the factory with this slug. */
/** A factory's Conversations, newest activity first (ADR 0007). */
export const conversationsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["conversations", { factory: slug }],
    queryFn: () =>
      body(
        factoryApi.conversations.$get({ param: { slug }, query: {} }),
        "Unable to load conversations",
      ),
  });

/** A factory's archived Conversations, newest archive first (#183). */
export const archivedConversationsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["conversations", { factory: slug, archived: true }],
    queryFn: () =>
      body(
        factoryApi.conversations.$get({
          param: { slug },
          query: { archived: "1" },
        }),
        "Unable to load archived conversations",
      ),
  });

export const conversationQuery = (id: number) =>
  queryOptions({
    queryKey: ["conversation", id],
    queryFn: () =>
      body(
        client.conversations[":id"].$get({ param: { id: String(id) } }),
        "Unable to load the conversation",
      ),
  });

/** Ask the factory's Foreman: starts a Conversation with the first message. */
export const startConversation = (
  slug: string,
  message: string,
  files: number[] = [],
) =>
  body(
    factoryApi.conversations.$post({
      param: { slug },
      json: { message, files },
    }),
    "Unable to ask the Foreman",
  );

/**
 * A feed's timeline (#234), a page at a time, newest first: a factory's, or
 * Home's (null). A Conversation or Work Item change refreshes every loaded
 * page (web/app/events.ts).
 */
export const timelineQuery = (slug: string | null) =>
  infiniteQueryOptions({
    queryKey: ["timeline", slug ?? { home: true }],
    queryFn: ({ pageParam }) => {
      const query = pageParam ? { before: pageParam } : {};
      return body(
        slug === null
          ? client.timeline.$get({ query })
          : factoryApi.timeline.$get({ param: { slug }, query }),
        "Unable to load the feed",
      );
    },
    initialPageParam: "",
    getNextPageParam: (page) => page.next ?? undefined,
  });

/** Start a Conversation in Home; its @mentions name the Foremen who answer. */
export const startHomeConversation = (message: string, files: number[] = []) =>
  body(
    client.conversations.$post({ json: { message, files } }),
    "Unable to ask in Home",
  );

/**
 * Upload one file for a message still being written (#182); it is pending
 * until a message names it. A refusal throws with the server's reason.
 */
export async function uploadConversationFile(file: File, signal?: AbortSignal) {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(serverUrl("/api/conversation-files"), {
    method: "POST",
    body: form,
    credentials: "same-origin",
    signal,
  });
  if (!response.ok)
    throw await failure(
      response,
      response.status === 413
        ? `${file.name}: it is larger than 10 MB.`
        : `${file.name}: unable to upload`,
    );
  return ((await response.json()) as { file: ConversationFileDto }).file;
}

/** Where a Work Item's copy of a Conversation file is served (#182). */
export const itemFileUrl = (itemId: number, fileId: number) =>
  serverUrl(`/api/items/${itemId}/files/${fileId}`);

/** Where a Conversation file's bytes are served. */
export const conversationFileUrl = (id: number) =>
  serverUrl(`/api/conversation-files/${id}`);

export interface WorkItemDraft {
  title: string;
  request: string;
  repo: string | null;
  spec: boolean;
  /** At Home: the factory of the Foreman whose answer it is made from. */
  factory?: string;
  /**
   * Linked Work Items (#148, #46): entry 2 and later, each with the earlier
   * entries it waits for (absent: the one just above it), in its named
   * factory.
   */
  linked?: (Omit<WorkItemDraft, "linked"> & { waitsFor?: number[] })[];
}

/** Make a Work Item from a Conversation (#145), or linked ones (#148); each request links back. */
export const makeWorkItem = (id: number, draft: WorkItemDraft) =>
  body(
    client.conversations[":id"]["work-items"].$post({
      param: { id: String(id) },
      json: { ...draft, linked: draft.linked ?? [] },
    }),
    "Unable to create the Work Item",
  );

/** Do an action a Foreman's answer offers. */
export const doAction = (id: number, message: number, index: number) =>
  body(
    client.conversations[":id"].messages[":message"].actions[":index"].$post({
      param: {
        id: String(id),
        message: String(message),
        index: String(index),
      },
    }),
    "Unable to do this",
  );

/** Rename a Conversation (#183); it gets no auto-title after. */
export const renameConversation = (id: number, title: string) =>
  body(
    client.conversations[":id"].$patch({
      param: { id: String(id) },
      json: { title },
    }),
    "Unable to rename the conversation",
  );

/** Stop the turn answering in a Conversation; what it wrote is kept. */
/** Home's archived Conversations (#183). */
export const archivedHomeConversationsQuery = () =>
  queryOptions({
    queryKey: ["conversations", { home: true, archived: true }],
    queryFn: () =>
      body(
        client.conversations.$get({ query: { home: "1", archived: "1" } }),
        "Unable to load archived conversations",
      ),
  });

/**
 * Unread Conversations per factory and at Home (#183). Under the
 * `conversations` key, so every Conversation change refetches it.
 */
export const unreadQuery = queryOptions({
  queryKey: ["conversations", "unread"],
  queryFn: () =>
    body(client.conversations.unread.$get(), "Unable to load unread counts"),
});

/** The Operator read a Conversation up to a message (#183). */
export const markConversationRead = (id: number, messageId: number) =>
  body(
    client.conversations[":id"].read.$post({
      param: { id: String(id) },
      json: { messageId },
    }),
    "Unable to mark the conversation read",
  );

/** Archive a Conversation, or bring it back to the feed (#183). */
export const archiveConversation = (id: number, archived: boolean) =>
  body(
    archived
      ? client.conversations[":id"].archive.$post({ param: { id: String(id) } })
      : client.conversations[":id"].unarchive.$post({
          param: { id: String(id) },
        }),
    archived
      ? "Unable to archive the conversation"
      : "Unable to unarchive the conversation",
  );

/**
 * What a permanent delete would remove (#237), read once when its dialog
 * opens: under a key of its own, so no live change refetches it meanwhile.
 */
export const deletePreviewQuery = (
  scope: { id: number } | { slug: string | null },
) =>
  queryOptions({
    queryKey: ["delete-preview", scope],
    queryFn: () =>
      body(
        client.conversations["delete-preview"].$get({
          query:
            "id" in scope
              ? { id: String(scope.id) }
              : scope.slug === null
                ? { home: "1" }
                : { factory: scope.slug },
        }),
        "Unable to read what would be deleted",
      ),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/** One Conversation as a delete's confirmation showed it (#237); any change since refuses it. */
export type SeenConversation = Pick<
  DeletePreviewDto["conversations"][number],
  "id" | "lastMessageId" | "archivedAt"
>;

/** Delete an archived Conversation for good, if it is still as shown (#237). */
export const deleteConversation = ({
  id,
  lastMessageId,
  archivedAt,
}: SeenConversation) =>
  body(
    client.conversations[":id"].delete.$post({
      param: { id: String(id) },
      json: { lastMessageId, archivedAt },
    }),
    "Unable to delete the conversation",
  );

/** The most Conversations the server takes in one bulk delete. */
export const DELETE_BATCH = 10_000;

/** What a bulk delete did (#237), as far as it is known. */
export interface DeleteAllResult extends DeleteArchivedDto {
  /** Sent, but no answer came: they may be deleted. */
  unknown: number[];
  /** Never sent, or refused before any was deleted. */
  untried: number[];
}

/**
 * Delete the archived Conversations a confirmation of this feed (null: Home)
 * showed (#237); what changed since is skipped. A request that fails ends it,
 * and the result keeps what the ones before it did.
 */
export async function deleteArchivedConversations(
  slug: string | null,
  conversations: readonly SeenConversation[],
): Promise<DeleteAllResult> {
  const result: DeleteAllResult = {
    deleted: [],
    skipped: [],
    unknown: [],
    untried: [],
  };
  const ids = conversations.map((c) => c.id);
  for (let at = 0; at < conversations.length; at += DELETE_BATCH) {
    const next = at + DELETE_BATCH;
    try {
      const done = await body(
        client.conversations["delete-archived"].$post({
          json: {
            scope: slug === null ? { home: true } : { factory: slug },
            conversations: conversations
              .slice(at, next)
              .map(({ id, lastMessageId, archivedAt }) => ({
                id,
                lastMessageId,
                archivedAt,
              })),
          },
        }),
        "Unable to delete the archived conversations",
      );
      result.deleted.push(...done.deleted);
      result.skipped.push(...done.skipped);
    } catch (error) {
      // The route answers these before it deletes anything.
      const refused =
        error instanceof ApiError &&
        ["invalid", "not_found"].includes(error.code);
      if (refused && at === 0) throw error;
      if (!refused) result.unknown = ids.slice(at, next);
      result.untried = ids.slice(refused ? at : next);
      break;
    }
  }
  return result;
}

/** Conversation titles for ⌘K (#183), archived ones included. */
export const searchConversations = (q: string) =>
  body(
    client.conversations.search.$get({ query: { q } }),
    "Unable to search conversations",
  );

/** Stop the turn answering in a Conversation; what it wrote is kept. */
export const stopConversation = (id: number) =>
  body(
    client.conversations[":id"].stop.$post({ param: { id: String(id) } }),
    "Unable to stop the answer",
  );

export const replyInConversation = (
  id: number,
  message: string,
  files: number[] = [],
) =>
  body(
    client.conversations[":id"].messages.$post({
      param: { id: String(id) },
      json: { message, files },
    }),
    "Unable to send the message",
  );

export const createWork = (slug: string, json: NewWork) =>
  body(
    factoryApi.items.$post({ param: { slug }, json }),
    "Unable to create the work item",
  );
export interface RunFilter {
  status?: RunStatus;
  agent?: string;
  /** A factory slug. */
  factory?: string;
}
export const runsQuery = ({ status, agent, factory }: RunFilter) =>
  queryOptions({
    queryKey: ["runs", { status, agent, factory }],
    queryFn: () =>
      body(
        client.runs.$get({
          query: {
            ...(status && { status }),
            ...(agent && { agent }),
            ...(factory && { factory }),
          },
        }),
        "Unable to load runs",
      ),
  });
export const automationsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["automations", slug],
    queryFn: () =>
      body(
        factoryApi.automations.$get({ param: { slug } }),
        "Unable to load automations",
      ),
  });
export type AutomationSave = InferRequestType<
  (typeof factoryApi.automations)[":name"]["$put"]
>["json"];
/**
 * Writes automation.md and reloads the definition. A refused edit throws its
 * problems; a page older than the file throws code "conflict".
 */
export const saveAutomation = (
  slug: string,
  name: string,
  json: AutomationSave,
) =>
  body(
    factoryApi.automations[":name"].$put({ param: { slug, name }, json }),
    "Unable to save the automation",
  );

/**
 * Keep the revision a save returned, so the next save continues from it even
 * before the list has been asked for again.
 */
export const rememberAutomation = (
  client: QueryClient,
  slug: string,
  name: string,
  revision: string,
) =>
  client.setQueryData(automationsQuery(slug).queryKey, (list) =>
    list?.map((a) => (a.name === name ? { ...a, revision } : a)),
  );

export type NewAutomation = InferRequestType<
  typeof factoryApi.automations.$post
>["json"];
/**
 * Writes automations/<name>/automation.md and reloads. A refused automation
 * throws its problems; a taken name throws code "conflict".
 */
export const createAutomation = (slug: string, json: NewAutomation) =>
  body(
    factoryApi.automations.$post({ param: { slug }, json }),
    "Unable to create the automation",
  );

/**
 * Deletes the automation's folder and reloads; its work items stay. A page
 * older than automation.md throws code "conflict".
 */
export const deleteAutomation = (
  slug: string,
  name: string,
  revision: string,
) =>
  body(
    factoryApi.automations[":name"].$delete({
      param: { slug, name },
      json: { revision },
    }),
    "Unable to delete the automation",
  );

/** The next fire time of a cron being edited, or valid: false. */
export const cronPreviewQuery = (slug: string, cron: string) =>
  queryOptions({
    queryKey: ["cron-preview", slug, cron],
    queryFn: () =>
      body(
        factoryApi.automations["cron-preview"].$get({
          param: { slug },
          query: { cron },
        }),
        "Unable to check the schedule",
      ),
    staleTime: 60_000,
  });

/** Run now: creates a work item for the automation, as its trigger would. */
export const runAutomation = (slug: string, name: string) =>
  body(
    factoryApi.automations[":name"].run.$post({ param: { slug, name } }),
    "Unable to run the automation",
  );
export const agentsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["agents", slug],
    queryFn: () =>
      body(
        factoryApi.agents.$get({ param: { slug } }),
        "Unable to load agents",
      ),
  });
export const agentQuery = (slug: string, name: string) =>
  queryOptions({
    queryKey: ["agents", slug, name],
    queryFn: () =>
      body(
        factoryApi.agents[":name"].$get({ param: { slug, name } }),
        "Unable to load agent",
      ),
  });

/** The models a harness CLI offers, as it reports them; cached by the server for an hour. */
export const modelsQuery = (harness: ListedHarness) =>
  queryOptions({
    queryKey: ["models", harness],
    queryFn: async () => {
      const response = await client.models[":harness"].$get({
        param: { harness },
      });
      if (!response.ok)
        throw await failure(response, `Unable to list ${harness} models`);
      return (await response.json()).models;
    },
    staleTime: 10 * 60_000,
    retry: false,
  });

export type AgentSave = InferRequestType<
  (typeof factoryApi.agents)[":name"]["$put"]
>["json"];
export type AgentForm = Omit<AgentSave, "revision">;
/**
 * Writes agent.md and reloads the definition. A refused edit throws its problems;
 * a form older than the file throws code "conflict".
 */
export const saveAgent = (slug: string, name: string, json: AgentSave) =>
  body(
    factoryApi.agents[":name"].$put({ param: { slug, name }, json }),
    "Unable to save the agent",
  );

export type NewAgent = InferRequestType<typeof factoryApi.agents.$post>["json"];
/** Writes agents/<name>/agent.md and reloads; a refused agent throws its problems. */
export const createAgent = (slug: string, json: NewAgent) =>
  body(
    factoryApi.agents.$post({ param: { slug }, json }),
    "Unable to create the agent",
  );

/**
 * Deletes the agent's folder and reloads. A refusal throws code "policy" with
 * the loader's message; a page older than agent.md throws code "conflict".
 */
export const deleteAgent = (slug: string, name: string, revision: string) =>
  body(
    factoryApi.agents[":name"].$delete({
      param: { slug, name },
      json: { revision },
    }),
    "Unable to delete the agent",
  );

export const itemQuery = (id: number) =>
  queryOptions({
    queryKey: ["items", id],
    // A verify re-run reports back in minutes; poll until it does, live events or not.
    refetchInterval: (query) =>
      query.state.data?.verify?.rerunning ? 5000 : false,
    queryFn: () =>
      body(
        client.items[":id"].$get({ param: { id: String(id) } }),
        "Unable to load the work item",
      ),
  });

export const pullRequestQuery = (id: number) =>
  queryOptions({
    queryKey: ["pr", id],
    queryFn: () =>
      body(
        client.items[":id"].pr.$get({ param: { id: String(id) } }),
        "Unable to load the pull request",
      ),
  });

export const sendItemMessage = (id: number, message: string) =>
  body(
    client.items[":id"].messages.$post({
      param: { id: String(id) },
      json: { message },
    }),
    "Unable to send the message",
  );

export const cancelItem = (id: number) =>
  body(
    client.items[":id"].cancel.$post({ param: { id: String(id) } }),
    "Unable to cancel the work item",
  );

/** Confirm the merge of the pull request at `headSha`, the commit the page shows. */
export const mergeItemPr = (id: number, headSha: string, admin: boolean) =>
  body(
    client.items[":id"].merge.$post({
      param: { id: String(id) },
      json: { headSha, admin },
    }),
    "Unable to merge the pull request",
  );

/** `keepalive`: the request outlives a page that is being closed. */
export const retryItem = (id: number, options?: { keepalive: boolean }) =>
  body(
    client.items[":id"].retry.$post(
      { param: { id: String(id) } },
      { init: { ...options } },
    ),
    "Unable to retry the run",
  );

export const raiseBudget = (
  id: number,
  raise: { amountUsd: number; addReview: boolean },
) =>
  body(
    client.items[":id"]["raise-budget"].$post({
      param: { id: String(id) },
      json: raise,
    }),
    "Unable to raise the budget",
  );

/** Go on without it (#148, #46): the Work Item stops waiting for that one. */
export const goOnWithout = (id: number, other: number) =>
  body(
    client.items[":id"]["waits-for"][":other"].$delete({
      param: { id: String(id), other: String(other) },
    }),
    "Unable to stop waiting",
  );

/** Runs the item's verify again on its PR head now (#91). */
export const reverifyItem = (id: number) =>
  body(
    client.items[":id"].reverify.$post({ param: { id: String(id) } }),
    "Unable to re-run verify",
  );

export const raiseReviewLimit = (id: number) =>
  body(
    client.items[":id"]["raise-review-limit"].$post({
      param: { id: String(id) },
    }),
    "Unable to add a review",
  );

/** The Operator picks one of the item's Best-of-N attempts (#23). */
export const pickAttempt = (id: number, attempt: number) =>
  body(
    client.items[":id"].attempts[":attempt"].pick.$post({
      param: { id: String(id), attempt: String(attempt) },
    }),
    "Unable to pick the attempt",
  );

export const raiseRunLimit = (id: number) =>
  body(
    client.items[":id"]["raise-run-limit"].$post({ param: { id: String(id) } }),
    "Unable to raise the run limit",
  );

export type ApprovalDecision = InferRequestType<
  (typeof client.approvals)[":id"]["$post"]
>["json"];
export type LessonDecision = InferRequestType<
  (typeof client.lessons)[":id"]["$post"]
>["json"];
export const decideLesson = (id: number, json: LessonDecision) =>
  body(
    client.lessons[":id"].$post({ param: { id: String(id) }, json }),
    "Unable to send your decision",
  );

export const answerApproval = (
  id: number,
  json: ApprovalDecision,
  options?: { keepalive: boolean },
) =>
  body(
    client.approvals[":id"].$post(
      { param: { id: String(id) }, json },
      { init: { ...options } },
    ),
    "Unable to send your decision",
  );

/** New factory wizard: the gh login, its owners and the agent token. */
export const wizardGithubQuery = queryOptions({
  queryKey: ["wizard", "github"],
  queryFn: () =>
    body(client.wizard.github.$get(), "Unable to check the gh login"),
});
export const wizardReposQuery = (owner: string) =>
  queryOptions({
    queryKey: ["wizard", "repos", owner],
    queryFn: () =>
      body(
        client.wizard.repos.$get({ query: { owner } }),
        "Unable to list the repositories",
      ),
  });
/** Which of the repositories the token agents of the factory `slug` get can see. */
export const wizardAccessQuery = (repos: string[], slug?: string) =>
  queryOptions({
    queryKey: ["wizard", "access", repos, slug ?? null],
    queryFn: () =>
      body(
        client.wizard.access.$get({
          query: { repos: repos.join(","), ...(slug && { slug }) },
        }),
        "Unable to check the agent token",
      ),
  });
/** The slug and handle a factory name suggests, and whether they are free. */
export const wizardNameQuery = (name: string) =>
  queryOptions({
    queryKey: ["wizard", "name", name],
    queryFn: () =>
      body(
        client.wizard.name.$get({ query: { name } }),
        "Unable to check the name",
      ),
  });
/** The example folders of warpdotdev/warp-factory-examples. */
export const wizardExamplesQuery = queryOptions({
  queryKey: ["wizard", "examples"],
  queryFn: () =>
    body(client.wizard.examples.$get(), "Unable to list the Warp examples"),
  staleTime: 10 * 60_000,
});
type TemplateChoice = InferRequestType<
  typeof client.wizard.template.$get
>["query"];
/** The agents and intake a template starts with. */
export const wizardTemplateQuery = (query: TemplateChoice) =>
  queryOptions({
    queryKey: ["wizard", "template", query],
    queryFn: () =>
      body(
        client.wizard.template.$get({ query }),
        "Unable to read the template",
      ),
  });
export type CreationBody = InferRequestType<
  typeof client.wizard.preview.$post
>["json"];
/** The files Create would write, validated; nothing is written. */
export const wizardPreviewQuery = (json: CreationBody) =>
  queryOptions({
    queryKey: ["wizard", "preview", json],
    queryFn: () =>
      body(
        client.wizard.preview.$post({ json }),
        "Unable to preview the factory",
      ),
  });
/** A creation job's progress; /api/events announces each step. */
export const creationQuery = (id: string) =>
  queryOptions({
    queryKey: ["creation", id],
    queryFn: () =>
      body(
        client.wizard.creations[":id"].$get({ param: { id } }),
        "Unable to load the progress",
      ),
  });
export const startCreation = (json: CreationBody) =>
  body(client.wizard.creations.$post({ json }), "Unable to create the factory");
export const retryCreation = (id: string) =>
  body(
    client.wizard.creations[":id"].retry.$post({ param: { id } }),
    "Unable to retry",
  );

/** The registered factories; the page's boot-time list until the first refetch. */
export const factoriesQuery = queryOptions({
  queryKey: ["factories"],
  queryFn: () => body(client.factories.$get(), "Unable to load the factories"),
  initialData: factories,
  // The boot-time list is fresh; /api/events announces changes after it.
  initialDataUpdatedAt: () => Date.now(),
});

export const factorySettingsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["factories", slug],
    queryFn: () =>
      body(
        factoryApi.settings.$get({ param: { slug } }),
        "Unable to load the settings",
      ),
  });

export type FactoryRename = InferRequestType<
  typeof factoryApi.settings.$put
>["json"];
/** Renames the factory; a name another factory has throws code "policy". */
export const renameFactory = (slug: string, json: FactoryRename) =>
  body(
    factoryApi.settings.$put({ param: { slug }, json }),
    "Unable to save the settings",
  );

export type FactoryFileEdit = InferRequestType<
  typeof factoryApi.settings.definition.$put
>["json"];
/**
 * Writes the description or agent defaults into factory.yaml and reloads; a
 * stale revision throws code "conflict", an invalid definition its problems.
 */
export const saveFactoryFile = (slug: string, json: FactoryFileEdit) =>
  body(
    factoryApi.settings.definition.$put({ param: { slug }, json }),
    "Unable to save factory.yaml",
  );

export type LimitsEdit = InferRequestType<
  typeof factoryApi.settings.limits.$put
>["json"];
/** Saves the factory's limits for new Work Items; null resets one to its default. */
export const saveLimits = (slug: string, json: LimitsEdit) =>
  body(
    factoryApi.settings.limits.$put({ param: { slug }, json }),
    "Unable to save the limits",
  );

/** The approved lessons a factory's agents follow, and the room left for more. */
export const lessonsQuery = (slug: string) =>
  queryOptions({
    queryKey: ["factories", slug, "lessons"],
    queryFn: () =>
      body(
        factoryApi.lessons.$get({ param: { slug } }),
        "Unable to load the lessons",
      ),
  });

/** Edits one lesson, joins several into one, or, with no lines, removes them. */
export const changeLessons = (
  slug: string,
  json: { ids: number[]; lines: string[] },
) =>
  body(
    factoryApi.lessons.change.$post({ param: { slug }, json }),
    "Unable to change the lesson",
  );

/** A factory's last rules check, what it proposes and what Nakara applied. */
export const rulesQuery = (slug: string) =>
  queryOptions({
    queryKey: ["factories", slug, "rules"],
    queryFn: () =>
      body(
        factoryApi.rules.$get({ param: { slug } }),
        "Unable to load the proposed rules",
      ),
  });

export const checkRules = (slug: string) =>
  body(
    factoryApi.rules.check.$post({ param: { slug } }),
    "Unable to start the check",
  );

export type RulesDecision = InferRequestType<
  typeof factoryApi.rules.decide.$post
>["json"];
export const decideRules = (slug: string, json: RulesDecision) =>
  body(
    factoryApi.rules.decide.$post({ param: { slug }, json }),
    "Unable to save the decision",
  );

export type NotificationsEdit = InferRequestType<
  typeof factoryApi.settings.notifications.$put
>["json"];
/** Saves the factory's Slack channel or notification switches; a "#name" comes back as its channel ID. */
export const saveNotifications = (slug: string, json: NotificationsEdit) =>
  body(
    factoryApi.settings.notifications.$put({ param: { slug }, json }),
    "Unable to save the notifications",
  );

/** Pauses the factory: new Work Items wait in Intake; running work finishes. */
export const pauseFactory = (slug: string) =>
  body(
    factoryApi.pause.$post({ param: { slug } }),
    "Unable to pause the factory",
  );
/** Resumes the factory: the waiting work starts. */
export const resumeFactory = (slug: string) =>
  body(
    factoryApi.resume.$post({ param: { slug } }),
    "Unable to resume the factory",
  );

/** Deletes the factory; refused (code "policy") while it has active items. */
export const deleteFactory = (slug: string) =>
  body(factoryApi.$delete({ param: { slug } }), "Unable to delete the factory");

export type DefinitionMove = InferRequestType<
  typeof factoryApi.definition.move.$post
>["json"];
/** Moves a managed definition into a repository folder; it runs from there. */
export const moveDefinition = (slug: string, json: DefinitionMove) =>
  body(
    factoryApi.definition.move.$post({ param: { slug }, json }),
    "Unable to move the definition",
  );

/** Copies a repository definition into a Nakara-managed folder; it runs from there. */
export const adoptDefinition = (slug: string) =>
  body(
    factoryApi.definition.adopt.$post({ param: { slug } }),
    "Unable to have Nakara manage the definition",
  );
