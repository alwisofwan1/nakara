// Secrets from the UI (#243, slice 1; reverses #188 Q5): a write-only field
// per secret name. The value goes into the mode-600 secrets file and is never
// returned, logged or kept anywhere else; Nakara keeps only when it was set.
import { Hono } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";

import { SECRET_REF } from "../definition/load.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import {
  readSecrets,
  removeSecret,
  SECRET_NAME,
  writeSecret,
} from "../secrets.ts";
import { readConnectors } from "./connectors.ts";

export interface SecretUse {
  factory: string;
  /** A Connector or MCP server by name, or an agent that declares it. */
  by: string;
}

export interface SecretDto {
  name: string;
  /** In the secrets file now. */
  set: boolean;
  /** When it was last set through Nakara; null when set by hand or never. */
  setAt: string | null;
  usedBy: SecretUse[];
}

const apiError = (code: string, message: string) => ({
  error: { code, message },
});

const refs = (value: unknown) =>
  new Set(
    [...JSON.stringify(value ?? null).matchAll(SECRET_REF)].map(
      (m) => m[1] ?? "",
    ),
  );

/** Which servers and agents, in every factory, refer to each secret name. */
async function uses(
  registry: FactoryRegistry,
): Promise<Map<string, SecretUse[]>> {
  const out = new Map<string, SecretUse[]>();
  const add = (name: string, use: SecretUse) => {
    const list = out.get(name) ?? [];
    if (!list.some((u) => u.factory === use.factory && u.by === use.by))
      list.push(use);
    out.set(name, list);
  };
  for (const factory of registry.factories) {
    const slug = factory.record?.slug ?? "";
    // factory.yaml as written, so a Connector waiting for approval counts.
    for (const server of (await readConnectors(factory)).servers)
      for (const name of server.secrets)
        add(name, { factory: slug, by: server.name });
    const def = factory.definition;
    if (!def) continue;
    for (const [server, spec] of Object.entries(def.factory.mcpServers ?? {}))
      for (const name of refs(spec)) add(name, { factory: slug, by: server });
    for (const agent of [def.foreman, ...def.agents.values()]) {
      for (const name of agent.secrets)
        add(name, { factory: slug, by: agent.name });
      for (const [server, spec] of Object.entries(agent.mcpServers))
        for (const name of refs(spec))
          add(name, { factory: slug, by: `${agent.name} · ${server}` });
    }
  }
  return out;
}

const nameParam = validator("param", (value, c) => {
  const name = String(value.name ?? "");
  if (!SECRET_NAME.test(name) || name.length > 100)
    return c.json(
      apiError(
        "invalid",
        "A secret's name is A–Z, 0–9 and _, starting with a letter.",
      ),
      400,
    );
  return { name };
});

const putBody = validator("json", (value, c) => {
  const parsed = z
    .object({ value: z.string().min(1).max(8192) })
    .strict()
    .safeParse(value);
  if (!parsed.success)
    return c.json(apiError("invalid", "Paste the secret's value."), 400);
  return parsed.data;
});

export function secretRoutes(registry: FactoryRegistry, secretsPath: string) {
  const store = registry.store;
  const log = registry.telemetry.log;
  return new Hono()
    .get("/", async (c) => {
      let stored: Record<string, string> = {};
      let problem: string | null = null;
      try {
        stored = await readSecrets(secretsPath);
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      const used = await uses(registry);
      const times = store.repos.secretsMeta.setTimes();
      const names = [
        ...new Set([...Object.keys(stored), ...used.keys()]),
      ].sort();
      const secrets: SecretDto[] = names.map((name) => ({
        name,
        set: Boolean(stored[name]),
        setAt: stored[name] ? (times.get(name) ?? null) : null,
        usedBy: used.get(name) ?? [],
      }));
      return c.json({ file: secretsPath, problem, secrets }, 200);
    })
    .put("/:name", nameParam, putBody, async (c) => {
      const { name } = c.req.valid("param");
      try {
        await writeSecret(secretsPath, name, c.req.valid("json").value);
      } catch (error) {
        return c.json(
          apiError(
            "invalid",
            error instanceof Error ? error.message : String(error),
          ),
          400,
        );
      }
      store.repos.secretsMeta.markSet(name);
      // The name only: a value never reaches a log.
      log.info("secret.set", { name });
      const setAt = store.repos.secretsMeta.setTimes().get(name) ?? null;
      return c.json({ name, set: true, setAt }, 200);
    })
    .delete("/:name", nameParam, async (c) => {
      const { name } = c.req.valid("param");
      const usedBy = (await uses(registry)).get(name) ?? [];
      if (usedBy.length)
        return c.json(
          apiError(
            "in_use",
            `${name} is used by ${usedBy.map((u) => `${u.by} in ${u.factory}`).join(", ")}; remove it there first.`,
          ),
          409,
        );
      try {
        await removeSecret(secretsPath, name);
      } catch (error) {
        return c.json(
          apiError(
            "invalid",
            error instanceof Error ? error.message : String(error),
          ),
          400,
        );
      }
      store.repos.secretsMeta.forget(name);
      log.info("secret.removed", { name });
      return c.json({ name, set: false }, 200);
    });
}
