// The Connectors tab (#188, slice 2): a factory's MCP servers as factory.yaml
// has them, which of them Conversations read through, the catalog, and the
// writes. Never a secret's value, a server's args, env or header values.
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { Hono } from "hono";
import { validator } from "hono/validator";
import { parse } from "yaml";
import { z } from "zod";

import {
  CONNECTOR_CATALOG,
  type CatalogEntry,
  catalogEntry,
} from "../definition/connector-catalog.ts";
import { connectorsOf } from "../definition/connectors.ts";
import { fileRevision, SECRET_REF } from "../definition/load.ts";
import { type ConnectorEdit, FACTORY_FILE } from "../definition/write.ts";
import {
  type ConnectorRead,
  connectorOriginKey,
  connectorReadKey,
  keepConnectorRead,
} from "../orchestrator/conversation-connectors.ts";
import type { ConnectorUsage } from "../db/connector-calls.ts";
import {
  type ConnectorTest,
  type TestTarget,
  testConnector,
} from "../orchestrator/connector-test.ts";
import {
  accessSecret,
  type ConnectorOAuthDto,
  finishSignIn,
  oauthBase,
  oauthDto,
  oauthRecord,
  refreshIfDue,
  secretBase,
  signOut,
  startSignIn,
} from "../orchestrator/connector-oauth.ts";
import type { Factory } from "../orchestrator/factory.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { searchRegistry } from "../mcp/registry.ts";
import { readSecrets } from "../secrets.ts";
import { checkResultDto, problemDto } from "./definition.ts";

export interface ConnectorDto {
  name: string;
  /** The catalog entry's title, or the server's name. */
  title: string;
  catalog: string | null;
  transport: "command" | "url";
  /** The command's program, or the URL's host: never args or a query. */
  target: string;
  conversation: boolean;
  agents: boolean;
  tools: string[];
  hosts: string[];
  secrets: string[];
  missingSecrets: string[];
  /** applied: the running definition has it as written; waiting: for the Operator's approval; not applied: the last reload failed. */
  status: "applied" | "waiting" | "not applied";
  lastRead: ConnectorRead | null;
  /** ok: its last read or Test served tools; failing: it failed; untested: never read; waiting: for approval (#243). */
  health: ConnectorHealth;
  /** When the health began: the last read, or when it began failing; null when untested or waiting. */
  healthSince: string | null;
  /** Calls over the last USAGE_DAYS days, from Conversations and agent runs. */
  usage: ConnectorUsage;
  /** Its OAuth sign-in, for a hosted server whose header names a {{…_OAUTH_ACCESS}} secret; else null (#243). */
  oauth: ConnectorOAuthDto | null;
  /** Added from the MCP Registry or a pasted config and not yet read well: Nakara checked none of it (#243). */
  unverified: boolean;
}

export type ConnectorHealth = "ok" | "failing" | "untested" | "waiting";

const EMPTY_USAGE: ConnectorUsage = {
  calls: 0,
  errors: 0,
  byTool: [],
  conversations: [],
  conversationCount: 0,
  agentRuns: 0,
};

/** The window a Connector's usage covers. */
export const USAGE_DAYS = 7;

/** A Connector's health from its status and last read (#243). */
export function connectorHealth(
  status: ConnectorDto["status"],
  read: ConnectorRead | null,
): { health: ConnectorHealth; healthSince: string | null } {
  if (status === "waiting") return { health: "waiting", healthSince: null };
  if (!read) return { health: "untested", healthSince: null };
  if (read.error)
    return { health: "failing", healthSince: read.failingSince ?? read.at };
  return { health: "ok", healthSince: read.at };
}

export interface ConnectorsDto {
  /** managed: Nakara writes factory.yaml; repo: the factory's repository owns it, read only here. */
  editable: boolean;
  revision: string | null;
  servers: ConnectorDto[];
  /** Reach lines waiting for approval, for any change; null when none. */
  pending: string[] | null;
  secretsFile: string;
  /** Why the secrets file cannot be read; null when it can (or is absent). */
  secretsProblem: string | null;
  catalog: CatalogEntry[];
}

type RawServer = Record<string, unknown>;

const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** An npm spec without its version: `@sentry/mcp-server@4.9.0` → `@sentry/mcp-server`. */
const packageOf = (arg: string) => arg.replace(/(?<=.)@[^@/]+$/, "");

/** The catalog entry a server came from: by its name, else by its package, binary or URL. */
function catalogOf(name: string, s: RawServer): CatalogEntry | undefined {
  const byName = catalogEntry(name);
  if (byName) return byName;
  const packages = strings(s.args).map(packageOf);
  return CONNECTOR_CATALOG.find((e) => {
    if ("url" in e.server) return s.url === e.server.url;
    if (e.server.command !== "npx") return s.command === e.server.command;
    const pkg = e.server.args.find((a) => a.includes("@", 1));
    return s.command === "npx" && !!pkg && packages.includes(packageOf(pkg));
  });
}

function hostsOf(s: RawServer): string[] {
  const host =
    typeof s.url === "string" ? URL.parse(s.url)?.hostname : undefined;
  return [...new Set([...(host ? [host] : []), ...strings(s.egress)])];
}

function secretsOf(s: RawServer): string[] {
  return [
    ...new Set(
      [...JSON.stringify(s).matchAll(SECRET_REF)].map((m) => m[1] ?? ""),
    ),
  ].filter(Boolean);
}

/** factory.yaml's MCP servers as written, and the file's bytes. */
async function fileServers(factory: Factory) {
  const dir = factory.config.definitionDir;
  const bytes = await readFile(join(dir, FACTORY_FILE)).catch(() => null);
  let file: Record<string, unknown> = {};
  try {
    file = (bytes && parse(bytes.toString("utf8"))) ?? {};
  } catch {
    file = {};
  }
  const servers =
    file.mcpServers && typeof file.mcpServers === "object"
      ? (file.mcpServers as Record<string, RawServer>)
      : {};
  return { bytes, servers };
}

const record = (v: unknown): Record<string, string> =>
  v && typeof v === "object"
    ? Object.fromEntries(
        Object.entries(v).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        ),
      )
    : {};

/** What a Test reads of a server as written: its transport, listed tools and hosts. */
function testTargetOf(name: string, s: RawServer): TestTarget | null {
  const server =
    typeof s.url === "string"
      ? { url: s.url, headers: record(s.headers) }
      : typeof s.command === "string"
        ? { command: s.command, args: strings(s.args), env: record(s.env) }
        : null;
  if (!server) return null;
  return { name, server, tools: strings(s.tools), hosts: hostsOf(s) };
}

export async function readConnectors(factory: Factory): Promise<ConnectorsDto> {
  const { bytes, servers } = await fileServers(factory);
  const running = factory.definition?.factory.mcpServers ?? {};
  const pending = factory.pendingReach();
  let secretsProblem: string | null = null;
  let stored: Record<string, string> = {};
  try {
    stored = await readSecrets(factory.config.secretsPath);
  } catch (error) {
    secretsProblem = error instanceof Error ? error.message : String(error);
  }
  const factoryId = factory.record?.id;
  const store = factory.store;
  const since = new Date(Date.now() - USAGE_DAYS * 86_400_000).toISOString();
  return {
    editable: factory.record?.definition_mode === "managed",
    revision: bytes ? fileRevision(bytes) : null,
    pending,
    secretsFile: factory.config.secretsPath,
    secretsProblem,
    catalog: [...CONNECTOR_CATALOG],
    servers: Object.entries(servers)
      .filter(([, s]) => s && typeof s === "object" && !("warpId" in s))
      .map(([name, s]): ConnectorDto => {
        const entry = catalogOf(name, s);
        const secrets = secretsOf(s);
        const last =
          factoryId === undefined
            ? undefined
            : store.getKv(connectorReadKey(factoryId, name));
        const lastRead = last ? (JSON.parse(last) as ConnectorRead) : null;
        const applied =
          name in running &&
          isDeepStrictEqual(
            JSON.parse(JSON.stringify(running[name])),
            JSON.parse(JSON.stringify(s)),
          );
        const status: ConnectorDto["status"] = applied
          ? "applied"
          : pending
            ? "waiting"
            : "not applied";
        return {
          name,
          title: entry?.title ?? name,
          catalog: entry?.id ?? null,
          transport: typeof s.url === "string" ? "url" : "command",
          target:
            typeof s.url === "string"
              ? (URL.parse(s.url)?.host ?? "")
              : (String(s.command ?? "")
                  .split("/")
                  .pop() ?? ""),
          conversation: s.conversation === true,
          agents: s.agents !== false,
          tools: strings(s.tools),
          hosts: hostsOf(s),
          secrets,
          missingSecrets: secretsProblem
            ? secrets
            : secrets.filter((n) => !stored[n]),
          status,
          lastRead,
          ...connectorHealth(status, lastRead),
          usage:
            factoryId === undefined
              ? EMPTY_USAGE
              : store.repos.connectorCalls.usage(factoryId, name, since),
          unverified:
            factoryId !== undefined &&
            store.getKv(connectorOriginKey(factoryId, name)) !== undefined,
          oauth: oauthBase(s)
            ? oauthDto(
                factoryId === undefined
                  ? null
                  : oauthRecord(store, factoryId, name),
                stored,
              )
            : null,
        };
      }),
  };
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const TOOL = z.string().regex(/^[\w-]+$/);
const HOST = z
  .string()
  .regex(
    /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$|^[a-z0-9-]+$/i,
  );

const putBody = z
  .object({
    revision: z.string(),
    /** Fill the transport, secrets, hosts and default tools from a catalog entry. */
    catalog: z.string().optional(),
    /** With `catalog`: the vendor's hosted server, signed in with OAuth (#243). */
    oauth: z.boolean().optional(),
    /** Filled from the MCP Registry or a pasted config: unverified until a Test passes (#243). */
    origin: z.enum(["registry", "pasted"]).optional(),
    server: z
      .union([
        z
          .object({
            command: z.string().min(1).max(500),
            args: z.array(z.string().max(2000)).max(50).default([]),
            env: z.record(z.string(), z.string().max(2000)).default({}),
          })
          .strict(),
        z
          .object({
            url: z.url().max(2000),
            headers: z.record(z.string(), z.string().max(2000)).default({}),
          })
          .strict(),
      ])
      .optional(),
    tools: z.array(TOOL).max(200).optional(),
    conversation: z.boolean().optional(),
    agents: z.boolean().optional(),
    egress: z.array(HOST).max(50).optional(),
  })
  .strict();

/** The write a body asks for; null for an unknown catalog entry. */
function connectorEdit(
  body: Omit<z.infer<typeof putBody>, "revision">,
  name: string,
): ConnectorEdit | null {
  const entry = body.catalog ? catalogEntry(body.catalog) : undefined;
  if (body.catalog && !entry) return null;
  if (body.oauth) {
    if (!entry?.oauth) return null;
    // The hosted server; its header names the token by secret, so the
    // sign-in fills it like any secret (ADR 0005).
    const server = {
      url: entry.oauth.url,
      headers: {
        Authorization: `Bearer {{${accessSecret(secretBase(name))}}}`,
      },
    };
    return {
      server,
      tools: body.tools ?? entry.oauth.tools,
      conversation: body.conversation,
      agents: body.agents,
      egress: body.egress,
      secrets: secretsOf(server),
    };
  }
  const server = body.server ?? entry?.server;
  return {
    server,
    tools: body.tools ?? entry?.tools,
    conversation: body.conversation,
    agents: body.agents,
    egress:
      body.egress ??
      (entry && "command" in entry.server ? entry.hosts : undefined),
    secrets: [
      ...(entry?.secrets.map((s) => s.name) ?? []),
      ...(server ? secretsOf(server) : []),
    ],
  };
}

const nameParam = validator("param", (value, c) => {
  const name = String(value.name ?? "");
  if (!NAME.test(name) || name === "nakara")
    return c.json(
      apiError(
        "invalid",
        "A connector's name is 1–40 lowercase letters, digits, - or _, and not nakara.",
      ),
      400,
    );
  return { name };
});

const apiError = (code: string, message: string) => ({
  error: { code, message },
});

/** Runs a Test in the factory's Foreman sandbox; a saved Connector keeps it as its last read. */
async function runTest(
  factory: Factory,
  target: TestTarget,
  keep: boolean,
): Promise<ConnectorTest> {
  const def = factory.definition;
  const log = factory.telemetry.log;
  const result: ConnectorTest = def
    ? await testConnector(
        def,
        factory.config,
        target,
        (value) => log.addSecret(value),
        async () => {
          const id = factory.record?.id;
          if (keep && id !== undefined)
            await refreshIfDue(
              factory.store,
              factory.config.secretsPath,
              id,
              target.name,
            );
        },
      )
    : {
        connector: target.name,
        offered: [],
        withheld: [],
        served: [],
        error: "The factory has no valid definition loaded.",
        at: new Date().toISOString(),
        test: true,
        ms: 0,
      };
  log.info("connector.tested", {
    connector: target.name,
    ok: !result.error,
    ms: result.ms,
  });
  const id = factory.record?.id;
  if (keep && id !== undefined) keepConnectorRead(factory.store, id, result);
  return result;
}

export function connectorRoutes() {
  return (
    new Hono<{ Variables: { factory: Factory } }>()
      .get("/", async (c) => c.json(await readConnectors(c.var.factory), 200))
      // Test a draft from the add form (#243): the body a save would send,
      // without the revision; its secrets are read from the file, saved first.
      .post(
        "/test",
        validator("json", (value, c) => {
          const parsed = putBody
            .omit({ revision: true })
            .extend({ name: z.string().regex(NAME) })
            .safeParse(value);
          if (!parsed.success)
            return c.json(
              apiError(
                "invalid",
                parsed.error.issues[0]?.message ?? "Invalid connector",
              ),
              400,
            );
          return parsed.data;
        }),
        async (c) => {
          const { name, ...body } = c.req.valid("json");
          const edit = connectorEdit(body, name);
          if (!edit?.server)
            return c.json(
              apiError("invalid", "Give the server's command or URL."),
              400,
            );
          const target = testTargetOf(name, {
            ...edit.server,
            tools: edit.tools ?? [],
            egress: edit.egress ?? [],
          });
          if (!target)
            return c.json(
              apiError("invalid", "Give the server's command or URL."),
              400,
            );
          return c.json(await runTest(c.var.factory, target, false), 200);
        },
      )
      // Test a Connector as factory.yaml has it, applied or waiting (#243).
      .post("/:name/test", nameParam, async (c) => {
        const { name } = c.req.valid("param");
        const raw = (await fileServers(c.var.factory)).servers[name];
        const target =
          raw && typeof raw === "object" ? testTargetOf(name, raw) : null;
        if (!target)
          return c.json(apiError("not_found", `No server ${name}.`), 404);
        return c.json(await runTest(c.var.factory, target, true), 200);
      })
      // Sign in with OAuth (#243, slice 3): where the Operator's browser goes.
      .post("/:name/oauth", nameParam, async (c) => {
        const { name } = c.req.valid("param");
        const factory = c.var.factory;
        const raw = (await fileServers(factory)).servers[name];
        const id = factory.record?.id;
        if (!raw || typeof raw !== "object" || id === undefined)
          return c.json(apiError("not_found", `No server ${name}.`), 404);
        const server = raw as { url?: unknown; headers?: unknown };
        if (typeof server.url !== "string" || !oauthBase(server))
          return c.json(
            apiError("invalid", `${name} does not sign in with OAuth.`),
            400,
          );
        const entry = CONNECTOR_CATALOG.find(
          (e) => e.oauth?.url === server.url,
        );
        try {
          const url = await startSignIn(factory.store, {
            factoryId: id,
            name,
            server: {
              url: server.url,
              headers: server.headers as Record<string, string>,
            },
            redirectUri: `${rootUrl(c.req.raw, factory.config)}/api/connectors/oauth/callback`,
            scope: entry?.oauth?.scope ?? null,
          });
          return c.json({ url }, 200);
        } catch (error) {
          return c.json(
            apiError(
              "oauth",
              error instanceof Error ? error.message : String(error),
            ),
            502,
          );
        }
      })
      // Sign out: revoke at the vendor where it can, and forget the tokens.
      .post("/:name/sign-out", nameParam, async (c) => {
        const { name } = c.req.valid("param");
        const factory = c.var.factory;
        const id = factory.record?.id;
        if (id === undefined)
          return c.json(apiError("not_found", `No server ${name}.`), 404);
        const result = await signOut(
          factory.store,
          factory.config.secretsPath,
          id,
          name,
        );
        factory.telemetry.log.info("connector.signed_out", {
          connector: name,
          revoked: result.revoked,
        });
        return c.json(result, 200);
      })
      .put(
        "/:name",
        nameParam,
        validator("json", (value, c) => {
          const parsed = putBody.safeParse(value);
          if (!parsed.success)
            return c.json(
              apiError(
                "invalid",
                parsed.error.issues[0]?.message ?? "Invalid connector",
              ),
              400,
            );
          return parsed.data;
        }),
        async (c) => {
          const { name } = c.req.valid("param");
          const body = c.req.valid("json");
          if (c.var.factory.record?.definition_mode !== "managed")
            return c.json(
              apiError(
                "read_only",
                "This factory's definition lives in its repository: add the server to factory.yaml there.",
              ),
              409,
            );
          const edit = connectorEdit(body, name);
          if (!edit)
            return c.json(
              apiError("invalid", `No catalog entry ${body.catalog}.`),
              400,
            );
          const result = await c.var.factory.saveConnector(
            name,
            edit,
            body.revision,
          );
          if (!result.ok && result.code === "conflict")
            return c.json(apiError("conflict", result.message), 409);
          if (!result.ok)
            return c.json(
              {
                error: {
                  code: "invalid_definition",
                  message: `The connector would make the definition invalid; nothing was saved: ${result.errors.map((e) => e.message).join("; ")}`,
                  problems: result.errors.map(problemDto),
                },
              },
              422,
            );
          markOrigin(c.var.factory, name, body.origin);
          return c.json(
            {
              ...(result.reload
                ? checkResultDto(result.reload)
                : { ok: true, errors: [], warnings: [] }),
              revision: result.revision ?? body.revision,
              pending: c.var.factory.pendingReach(),
            },
            200,
          );
        },
      )
      .delete(
        "/:name",
        validator("json", (value, c) => {
          const parsed = z.object({ revision: z.string() }).safeParse(value);
          if (!parsed.success)
            return c.json(
              apiError("invalid", "Send the file's revision."),
              400,
            );
          return parsed.data;
        }),
        async (c) => {
          const name = c.req.param("name");
          if (c.var.factory.record?.definition_mode !== "managed")
            return c.json(
              apiError(
                "read_only",
                "This factory's definition lives in its repository.",
              ),
              409,
            );
          const result = await c.var.factory.saveConnector(
            name,
            null,
            c.req.valid("json").revision,
          );
          if (!result.ok && result.code === "conflict")
            return c.json(apiError("conflict", result.message), 409);
          if (!result.ok)
            return c.json(
              {
                error: {
                  code: "invalid_definition",
                  message: result.errors.map((e) => e.message).join("; "),
                  problems: result.errors.map(problemDto),
                },
              },
              422,
            );
          // Its last read and Inbox card go with it (#243).
          const id = c.var.factory.record?.id;
          if (id !== undefined)
            for (const key of [
              connectorReadKey(id, name),
              `connector:${id}:${name}:dismissed`,
              connectorOriginKey(id, name),
            ])
              c.var.factory.store.repos.kv.deleteKv(key);
          return c.json({ ok: true, revision: result.revision ?? null }, 200);
        },
      )
  );
}

/** One factory's Connectors, for Home (#188, slice 3). */
export interface FactoryConnectorsDto {
  slug: string;
  name: string;
  editable: boolean;
  servers: ConnectorDto[];
  pending: string[] | null;
}

/** What adding to one factory did. */
export interface ConnectorAddResult {
  slug: string;
  ok: boolean;
  /** Reach waiting for approval in that factory; null when none. */
  pending: string[] | null;
  error: string | null;
}

const homePutBody = putBody
  .omit({ revision: true })
  .extend({ factories: z.array(z.string()).min(1).max(50) });

/**
 * Home's Connectors (#188, slice 3): every factory's, and adding one to
 * several factories at once. Each factory's file is written and approved
 * on its own; one that refuses does not stop the others.
 */
export function homeConnectorRoutes(registry: FactoryRegistry) {
  return (
    new Hono()
      // The MCP Registry, searched from the host (#243, slice 4).
      .get("/registry", async (c) => {
        if (registry.config.offline)
          return c.json(
            apiError(
              "offline",
              "NAKARA_OFFLINE is set, so Nakara does not search the MCP Registry.",
            ),
            409,
          );
        const q = (c.req.query("q") ?? "").trim();
        if (q.length < 2 || q.length > 100)
          return c.json(
            apiError("invalid", "Search for 2 to 100 characters."),
            400,
          );
        try {
          return c.json({ entries: await searchRegistry(q) }, 200);
        } catch (error) {
          return c.json(
            apiError(
              "registry",
              error instanceof Error
                ? `The MCP Registry could not be searched: ${error.message}`
                : String(error),
            ),
            502,
          );
        }
      })
      // The vendor sends the Operator's browser back here (#243, slice 3).
      .get("/oauth/callback", async (c) => {
        const base = registry.config.basePath;
        const page = (message: string, status: 400) =>
          c.html(
            `<!doctype html><meta charset="utf-8"><title>Sign-in</title><p>${escapeHtml(message)}</p><p><a href="${base}/home/connectors">Back to Connectors</a></p>`,
            status,
          );
        const refused = c.req.query("error");
        if (refused)
          return page(
            `The sign-in did not finish: ${c.req.query("error_description") ?? refused}.`,
            400,
          );
        try {
          const done = await finishSignIn(
            registry.store,
            registry.config.secretsPath,
            {
              state: c.req.query("state") ?? "",
              code: c.req.query("code") ?? "",
            },
          );
          const factory = registry.factories.find(
            (f) => f.record?.id === done.factoryId,
          );
          factory?.telemetry.log.info("connector.signed_in", {
            connector: done.name,
          });
          const slug = factory?.record?.slug;
          return c.redirect(
            slug
              ? `${base}/f/${slug}/connectors#connector-${done.name}`
              : `${base}/home/connectors`,
            302,
          );
        } catch (error) {
          return page(
            error instanceof Error ? error.message : String(error),
            400,
          );
        }
      })
      .get("/", async (c) => {
        const factories: FactoryConnectorsDto[] = [];
        for (const factory of registry.factories) {
          const read = await readConnectors(factory);
          factories.push({
            slug: factory.record?.slug ?? "",
            name: factory.record?.name ?? "",
            editable: read.editable,
            servers: read.servers,
            pending: read.pending,
          });
        }
        return c.json({ factories, catalog: [...CONNECTOR_CATALOG] }, 200);
      })
      .put(
        "/:name",
        nameParam,
        validator("json", (value, c) => {
          const parsed = homePutBody.safeParse(value);
          if (!parsed.success)
            return c.json(
              apiError(
                "invalid",
                parsed.error.issues[0]?.message ?? "Invalid connector",
              ),
              400,
            );
          return parsed.data;
        }),
        async (c) => {
          const { name } = c.req.valid("param");
          const { factories: slugs, ...body } = c.req.valid("json");
          const edit = connectorEdit(body, name);
          if (!edit)
            return c.json(
              apiError("invalid", `No catalog entry ${body.catalog}.`),
              400,
            );
          const results: ConnectorAddResult[] = [];
          for (const slug of new Set(slugs)) {
            const factory = registry.get(slug);
            const failed = (error: string) =>
              results.push({ slug, ok: false, pending: null, error });
            if (!factory) {
              failed("No such factory.");
              continue;
            }
            if (factory.record?.definition_mode !== "managed") {
              failed("Its definition lives in its repository.");
              continue;
            }
            const { revision } = await readConnectors(factory);
            const result = await factory.saveConnector(
              name,
              edit,
              revision ?? "",
            );
            if (!result.ok)
              failed(
                result.code === "conflict"
                  ? result.message
                  : result.errors.map((e) => e.message).join("; "),
              );
            else {
              markOrigin(factory, name, body.origin);
              results.push({
                slug,
                ok: true,
                pending: factory.pendingReach(),
                error: null,
              });
            }
          }
          return c.json({ results }, 200);
        },
      )
  );
}

export interface ConnectorsSummaryDto {
  /** Running Connectors across factories. */
  total: number;
  ok: number;
  untested: number;
  /** The failing ones, longest failing first. */
  failing: { factory: string; name: string; title: string; since: string }[];
}

/** Every factory's running Connectors and their health, for the Health panel (#243). */
export function connectorsSummary(
  registry: FactoryRegistry,
): ConnectorsSummaryDto {
  const out: ConnectorsSummaryDto = {
    total: 0,
    ok: 0,
    untested: 0,
    failing: [],
  };
  for (const factory of registry.factories) {
    const def = factory.definition;
    const id = factory.record?.id;
    if (!def || id === undefined) continue;
    for (const c of connectorsOf(def)) {
      if (c.name === "nakara") continue;
      out.total++;
      const raw = factory.store.getKv(connectorReadKey(id, c.name));
      const read = raw ? (JSON.parse(raw) as ConnectorRead) : null;
      const { health, healthSince } = connectorHealth("applied", read);
      if (health === "ok") out.ok++;
      else if (health === "untested") out.untested++;
      else if (health === "failing")
        out.failing.push({
          factory: factory.record?.slug ?? "",
          name: c.name,
          title: catalogOf(c.name, c.server as RawServer)?.title ?? c.name,
          since: healthSince ?? "",
        });
    }
  }
  out.failing.sort((a, b) => a.since.localeCompare(b.since));
  return out;
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ] ?? ch,
  );

/** Nakara's own URL as the browser sees it: the public URL, else this request's origin. */
function rootUrl(
  request: Request,
  config: { publicUrl?: string | undefined; basePath: string },
): string {
  if (config.publicUrl) return config.publicUrl.replace(/\/$/, "");
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const proto =
    request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto}://${host}${config.basePath}`;
}

/** Remembers that a saved Connector came from the Registry or a paste; a save without an origin keeps what was there. */
function markOrigin(
  factory: Factory,
  name: string,
  origin: "registry" | "pasted" | undefined,
): void {
  const id = factory.record?.id;
  if (origin && id !== undefined)
    factory.store.repos.kv.setKv(connectorOriginKey(id, name), origin);
}
