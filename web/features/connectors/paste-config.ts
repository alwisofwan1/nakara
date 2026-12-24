// A pasted MCP config (#243, slice 4), as Claude Desktop, Cursor, VS Code or
// Windsurf document it, mapped to the custom form. A literal secret in env or
// headers becomes a {{NAME}} reference; its value goes to the secrets file
// through the write-only secrets API and never into factory.yaml.

export interface PastedServer {
  /** The server's key in the config, made a valid Connector name. */
  name: string;
  server:
    | { command: string; args: string[]; env: Record<string, string> }
    | { url: string; headers: Record<string, string> };
  /** Values to save as secrets, by name. Never shown again once saved. */
  secrets: Record<string, string>;
}

const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;
const SECRET_KEY =
  /token|secret|key|password|passwd|auth|credential|cookie|pat$/i;
const REF = /^\{\{\w+\}\}$/;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Whether a value in env or headers is a secret to keep out of factory.yaml. */
export function looksSecret(key: string, value: string): boolean {
  if (!value || REF.test(value)) return false;
  if (SECRET_KEY.test(key)) return true;
  // A long run without spaces mixing letters and digits reads as a token.
  return (
    value.length >= 20 &&
    !/\s/.test(value) &&
    !/^https?:\/\//.test(value) &&
    /[A-Za-z]/.test(value) &&
    /\d/.test(value)
  );
}

function connectorName(key: string): string {
  const name = key
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 40);
  return name === "nakara" ? "nakara-server" : name || "server";
}

function secretName(server: string, key: string, taken: Set<string>): string {
  let name = SECRET_NAME.test(key)
    ? key
    : `${server}_${key}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  if (!/^[A-Z]/.test(name)) name = `MCP_${name}`;
  name = name.replace(/_+$/, "");
  let unique = name;
  for (let n = 2; taken.has(unique); n++) unique = `${name}_${n}`;
  taken.add(unique);
  return unique;
}

/** Each literal secret replaced by {{NAME}}; the values kept apart. */
function split(
  server: string,
  pairs: Record<string, unknown>,
  secrets: Record<string, string>,
  taken: Set<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(pairs)) {
    const value = String(raw ?? "");
    const bearer = /^(Bearer|Token|Basic)\s+(.+)$/i.exec(value);
    const literal = bearer ? (bearer[2] ?? "") : value;
    if (!looksSecret(key, literal) && !(bearer && !REF.test(literal))) {
      out[key] = value;
      continue;
    }
    const name = secretName(
      server,
      key.toLowerCase() === "authorization" ? `${server}_TOKEN` : key,
      taken,
    );
    secrets[name] = literal;
    out[key] = bearer ? `${bearer[1]} {{${name}}}` : `{{${name}}}`;
  }
  return out;
}

/** The servers in a pasted config; throws in words when it holds none. */
export function parseMcpConfig(text: string): PastedServer[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("That is not JSON: paste the config's whole { … } block.");
  }
  const root = record(json);
  // { mcpServers: {…} } (Claude Desktop, Cursor), { servers: {…} } (VS Code),
  // { mcp: { servers } }, a bare map of servers, or one server alone.
  const map = record(
    root.mcpServers ?? root.servers ?? record(root.mcp).servers ?? root,
  );
  const entries =
    "command" in map || "url" in map || "serverUrl" in map
      ? [["server", map] as const]
      : Object.entries(map);
  const taken = new Set<string>();
  const out: PastedServer[] = [];
  for (const [key, raw] of entries) {
    const s = record(raw);
    const name = connectorName(key);
    const prefix = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
    const secrets: Record<string, string> = {};
    const url = String(s.url ?? s.serverUrl ?? "");
    if (url) {
      out.push({
        name,
        server: {
          url,
          headers: split(prefix, record(s.headers), secrets, taken),
        },
        secrets,
      });
    } else if (typeof s.command === "string" && s.command) {
      out.push({
        name,
        server: {
          command: s.command,
          args: Array.isArray(s.args) ? s.args.map(String) : [],
          env: split(prefix, record(s.env), secrets, taken),
        },
        secrets,
      });
    }
  }
  if (out.length === 0)
    throw new Error(
      "No server found: a config lists each under mcpServers with a command or a url.",
    );
  return out;
}
