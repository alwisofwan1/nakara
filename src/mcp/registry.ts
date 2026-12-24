// The MCP Registry (#243, slice 4): search registry.modelcontextprotocol.io
// from the host and turn each entry into what the add form fills, pinned to
// the entry's version. Nakara checks none of it: the Operator sees so, and a
// Connector added from here is "unverified" until it passes a Test.
import { SECRET_NAME } from "../secrets.ts";

export const REGISTRY_URL = "https://registry.modelcontextprotocol.io";

/** One way to run an entry: a pinned package over stdio, or its hosted URL. */
export interface RegistryOption {
  /** E.g. "npm · stdio" or "hosted · streamable-http". */
  label: string;
  server:
    | { command: string; args: string[]; env: Record<string, string> }
    | { url: string; headers: Record<string, string> };
  /** Secrets its env or headers name, with what each is for. */
  secrets: { name: string; where: string }[];
  /** Hosts it reaches besides the vendor's, e.g. the package registry. */
  hosts: string[];
}

export interface RegistryEntryDto {
  /** The registry name, e.g. io.github.getsentry/sentry-mcp. */
  name: string;
  title: string;
  description: string;
  /** Who published it: the name's namespace. */
  publisher: string;
  version: string;
  website: string | null;
  repository: string | null;
  options: RegistryOption[];
  /** Ways it runs that Nakara cannot use, e.g. "oci" or "sse". */
  unsupported: string[];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** A secret name for a header or variable that is not one already. */
function secretName(prefix: string, name: string): string {
  if (SECRET_NAME.test(name)) return name;
  const base = `${prefix}_${name}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return /^[A-Z]/.test(base) ? base : `MCP_${base}`;
}

const PACKAGE_RUNNERS: Record<
  string,
  { command: string; pin: (id: string, v: string) => string; hosts: string[] }
> = {
  npm: {
    command: "npx",
    pin: (id, v) => `${id}@${v}`,
    hosts: ["registry.npmjs.org"],
  },
  pypi: {
    command: "uvx",
    pin: (id, v) => `${id}==${v}`,
    hosts: ["pypi.org", "files.pythonhosted.org"],
  },
};

/** The fixed values of a package's positional and named arguments. */
function argsOf(values: unknown[]): string[] {
  return values.flatMap((raw) => {
    const a = record(raw);
    const value = text(a.value) || text(a.default);
    if (text(a.type) === "named" && text(a.name))
      return value ? [text(a.name), value] : [];
    return value ? [value] : [];
  });
}

/** Maps one registry entry to the add form's options. */
export function registryEntry(raw: unknown): RegistryEntryDto | null {
  const s = record(record(raw).server ?? raw);
  const name = text(s.name);
  const version = text(s.version);
  if (!name || !version) return null;
  const prefix = name.split("/").pop() ?? name;
  const options: RegistryOption[] = [];
  const unsupported: string[] = [];
  for (const rawPackage of list(s.packages)) {
    const p = record(rawPackage);
    const kind = text(p.registryType);
    const runner = PACKAGE_RUNNERS[kind];
    const transport = text(record(p.transport).type) || "stdio";
    const id = text(p.identifier);
    if (!runner || transport !== "stdio" || !id) {
      unsupported.push(`${kind || "package"} · ${transport}`);
      continue;
    }
    const env: Record<string, string> = {};
    const secrets: RegistryOption["secrets"] = [];
    for (const rawVar of list(p.environmentVariables)) {
      const v = record(rawVar);
      const varName = text(v.name);
      if (!varName) continue;
      const fixed = text(v.value) || text(v.default);
      // A secret, or a required value with no default, is the Operator's to give.
      if (v.isSecret === true || (v.isRequired === true && !fixed)) {
        const secret = secretName(prefix, varName);
        env[varName] = `{{${secret}}}`;
        secrets.push({ name: secret, where: text(v.description) });
      } else if (fixed) env[varName] = fixed;
    }
    options.push({
      label: `${kind} · stdio`,
      server: {
        command: runner.command,
        args: [
          ...argsOf(list(p.runtimeArguments)),
          ...(kind === "npm" ? ["-y"] : []),
          runner.pin(id, text(p.version) || version),
          ...argsOf(list(p.packageArguments)),
        ],
        env,
      },
      secrets,
      hosts: runner.hosts,
    });
  }
  for (const rawRemote of list(s.remotes)) {
    const r = record(rawRemote);
    const transport = text(r.type);
    const url = text(r.url);
    // The gate speaks streamable HTTP; SSE is the older transport.
    if (transport !== "streamable-http" || !URL.canParse(url)) {
      unsupported.push(`hosted · ${transport || "unknown"}`);
      continue;
    }
    const headers: Record<string, string> = {};
    const secrets: RegistryOption["secrets"] = [];
    for (const rawHeader of list(r.headers)) {
      const h = record(rawHeader);
      const header = text(h.name);
      if (!header) continue;
      const fixed = text(h.value);
      if (h.isSecret === true || !fixed) {
        const secret = secretName(prefix, header);
        headers[header] =
          header.toLowerCase() === "authorization"
            ? `Bearer {{${secret}}}`
            : `{{${secret}}}`;
        secrets.push({ name: secret, where: text(h.description) });
      } else headers[header] = fixed;
    }
    options.push({
      label: "hosted · streamable-http",
      server: { url, headers },
      secrets,
      hosts: [],
    });
  }
  return {
    name,
    title: text(s.title) || prefix,
    description: text(s.description),
    publisher: name.split("/")[0] ?? name,
    version,
    website: text(s.websiteUrl) || null,
    repository: text(record(s.repository).url) || null,
    options,
    unsupported: [...new Set(unsupported)],
  };
}

const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; entries: RegistryEntryDto[] }>();

/** Searches the Registry's latest versions by name; cached 10 minutes per query. */
export async function searchRegistry(
  query: string,
  options: { fetch?: typeof fetch; now?: () => number; base?: string } = {},
): Promise<RegistryEntryDto[]> {
  const now = options.now ?? Date.now;
  const key = query.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && now() - hit.at < CACHE_MS) return hit.entries;
  const url = new URL("/v0/servers", options.base ?? REGISTRY_URL);
  url.searchParams.set("search", key);
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", "30");
  const response = await (options.fetch ?? fetch)(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new Error(`The MCP Registry answered HTTP ${response.status}.`);
  const body = record(await response.json());
  // The Registry matches a substring; a title or name that is the query comes first.
  const rank = (e: RegistryEntryDto) => {
    const words = [e.title, ...e.name.split(/[/._-]/)].map((w) =>
      w.toLowerCase(),
    );
    return words.includes(key)
      ? 0
      : words.some((w) => w.startsWith(key))
        ? 1
        : 2;
  };
  const entries = list(body.servers)
    .map(registryEntry)
    .filter((e): e is RegistryEntryDto => e !== null)
    .map((entry, i) => ({ entry, i, rank: rank(entry) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((r) => r.entry);
  for (const [k, v] of cache) if (now() - v.at >= CACHE_MS) cache.delete(k);
  cache.set(key, { at: now(), entries });
  return entries;
}
