// OAuth for hosted MCP servers (#243, slice 3): Nakara as an OAuth 2.1 public
// client, following the MCP authorization spec. It finds the server's
// authorization server (RFC 9728, then RFC 8414), registers itself where the
// server allows it (RFC 7591), and uses PKCE (S256) and RFC 8707's resource.
// Pure protocol: no store, no secrets file; `fetch` is injectable for tests.
import { createHash, randomBytes } from "node:crypto";

export type Fetch = typeof fetch;

export interface AuthServer {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
}

export interface Discovered {
  /** The protected resource: the MCP server's URL, as its metadata names it. */
  resource: string;
  server: AuthServer;
  scopes: string[];
}

export interface Tokens {
  access: string;
  refresh: string | null;
  /** ISO time; null when the server gives no lifetime. */
  expiresAt: string | null;
}

/** A refusal from the vendor, in its words where it gave some. */
export class OAuthError extends Error {
  /** The OAuth error code, e.g. invalid_grant. */
  readonly code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
  }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** HTTPS, or HTTP on loopback only (OAuth 2.1, 1.5). */
export function secureUrl(value: string): URL {
  const url = URL.parse(value);
  if (
    !url ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK.has(url.hostname))
    )
  )
    throw new OAuthError(`${value} is not an https URL.`);
  return url;
}

const TIMEOUT_MS = 15_000;

async function getJson(
  url: string,
  fetchFn: Fetch,
): Promise<Record<string, unknown> | null> {
  const response = await fetchFn(url, {
    headers: {
      accept: "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!response?.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  return body && typeof body === "object"
    ? (body as Record<string, unknown>)
    : null;
}

const text = (value: unknown) =>
  typeof value === "string" && value ? value : null;

/** RFC 8615 well-known URLs for `kind` at `issuer`, path-aware first. */
function wellKnown(issuer: URL, kind: string): string[] {
  const path = issuer.pathname.replace(/\/$/, "");
  const urls = [`${issuer.origin}/.well-known/${kind}${path}`];
  if (path) urls.push(`${issuer.origin}/.well-known/${kind}`);
  return urls;
}

/** The MCP server's authorization server and what it supports. */
export async function discover(
  serverUrl: string,
  fetchFn: Fetch = fetch,
): Promise<Discovered> {
  const url = secureUrl(serverUrl);
  let resource = `${url.origin}${url.pathname}`;
  let issuer = url.origin;
  let scopes: string[] = [];
  for (const candidate of wellKnown(url, "oauth-protected-resource")) {
    const meta = await getJson(candidate, fetchFn);
    const servers = meta?.authorization_servers;
    if (!meta || !Array.isArray(servers) || !text(servers[0])) continue;
    issuer = servers[0] as string;
    resource = text(meta.resource) ?? resource;
    if (Array.isArray(meta.scopes_supported))
      scopes = meta.scopes_supported.filter((s) => typeof s === "string");
    break;
  }
  const at = secureUrl(issuer);
  const candidates = [
    ...wellKnown(at, "oauth-authorization-server"),
    ...wellKnown(at, "openid-configuration"),
  ];
  for (const candidate of candidates) {
    const meta = await getJson(candidate, fetchFn);
    const authorize = text(meta?.authorization_endpoint);
    const token = text(meta?.token_endpoint);
    if (!meta || !authorize || !token) continue;
    const methods = meta.code_challenge_methods_supported;
    if (Array.isArray(methods) && !methods.includes("S256"))
      throw new OAuthError(
        `${issuer} does not support PKCE with S256, which Nakara requires.`,
      );
    return {
      resource,
      scopes,
      server: {
        issuer: text(meta.issuer) ?? issuer,
        authorizationEndpoint: secureUrl(authorize).href,
        tokenEndpoint: secureUrl(token).href,
        registrationEndpoint: text(meta.registration_endpoint),
        revocationEndpoint: text(meta.revocation_endpoint),
      },
    };
  }
  throw new OAuthError(
    `${url.host} publishes no OAuth metadata: it may take an API key instead.`,
  );
}

/** Registers Nakara as a public client; its client id. */
export async function register(
  server: AuthServer,
  redirectUri: string,
  fetchFn: Fetch = fetch,
): Promise<string> {
  if (!server.registrationEndpoint)
    throw new OAuthError(
      `${new URL(server.issuer).host} does not let Nakara register itself, so it needs a client id registered with the vendor.`,
    );
  const response = await fetchFn(secureUrl(server.registrationEndpoint), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Nakara",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await oauthBody(response, "Registration");
  const id = text(body.client_id);
  if (!id) throw new OAuthError("Registration returned no client id.");
  return id;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

export const newState = () => randomBytes(24).toString("base64url");

/** Where the Operator's browser goes to consent. */
export function authorizeUrl(options: {
  server: AuthServer;
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  resource: string;
  scope?: string | null;
}): string {
  const url = new URL(options.server.authorizationEndpoint);
  const params = {
    response_type: "code",
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    code_challenge: options.challenge,
    code_challenge_method: "S256",
    state: options.state,
    resource: options.resource,
    ...(options.scope && { scope: options.scope }),
  };
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  return url.href;
}

async function oauthBody(
  response: Response,
  what: string,
): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const code = text(record.error);
    const said = text(record.error_description) ?? code;
    throw new OAuthError(
      `${what} was refused (HTTP ${response.status})${said ? `: ${said}` : "."}`,
      code,
    );
  }
  return record;
}

async function tokenRequest(
  tokenEndpoint: string,
  form: Record<string, string>,
  fetchFn: Fetch,
  what: string,
  now: () => number,
): Promise<Tokens> {
  const response = await fetchFn(secureUrl(tokenEndpoint), {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await oauthBody(response, what);
  const access = text(body.access_token);
  if (!access) throw new OAuthError(`${what} returned no access token.`);
  const lifetime = Number(body.expires_in);
  return {
    access,
    refresh: text(body.refresh_token),
    expiresAt:
      Number.isFinite(lifetime) && lifetime > 0
        ? new Date(now() + lifetime * 1000).toISOString()
        : null,
  };
}

/** Trades the code the redirect brought for tokens. */
export function exchangeCode(
  options: {
    tokenEndpoint: string;
    clientId: string;
    code: string;
    verifier: string;
    redirectUri: string;
    resource: string;
  },
  fetchFn: Fetch = fetch,
  now: () => number = Date.now,
): Promise<Tokens> {
  return tokenRequest(
    options.tokenEndpoint,
    {
      grant_type: "authorization_code",
      code: options.code,
      code_verifier: options.verifier,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      resource: options.resource,
    },
    fetchFn,
    "Signing in",
    now,
  );
}

/** A new access token; the refresh token may rotate. */
export function refreshTokens(
  options: {
    tokenEndpoint: string;
    clientId: string;
    refresh: string;
    resource: string;
  },
  fetchFn: Fetch = fetch,
  now: () => number = Date.now,
): Promise<Tokens> {
  return tokenRequest(
    options.tokenEndpoint,
    {
      grant_type: "refresh_token",
      refresh_token: options.refresh,
      client_id: options.clientId,
      resource: options.resource,
    },
    fetchFn,
    "Refreshing the sign-in",
    now,
  );
}

/** Revokes `token` (RFC 7009); false when the vendor has no endpoint or refuses. */
export async function revoke(
  options: {
    revocationEndpoint: string | null;
    clientId: string;
    token: string;
    hint: "refresh_token" | "access_token";
  },
  fetchFn: Fetch = fetch,
): Promise<boolean> {
  if (!options.revocationEndpoint) return false;
  const response = await fetchFn(secureUrl(options.revocationEndpoint), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      token: options.token,
      token_type_hint: options.hint,
      client_id: options.clientId,
    }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  return response?.ok ?? false;
}
