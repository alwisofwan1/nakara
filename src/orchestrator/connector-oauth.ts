// A Connector's OAuth sign-in (#243, slice 3). The tokens are named secrets in
// the secrets file, `<BASE>_OAUTH_ACCESS` and `<BASE>_OAUTH_REFRESH`; the
// Connector's header refers to the access one by name, so a turn gets it like
// any secret (ADR 0005). The refresh runs here on the host, before a turn or
// Test needs the token: the refresh token never enters a sandbox. What else a
// sign-in needs (client id, endpoints, expiry) is kept in kv, never a value.
import type { Store } from "../db.ts";
import {
  authorizeUrl,
  discover,
  exchangeCode,
  type Fetch,
  newState,
  OAuthError,
  pkce,
  refreshTokens,
  register,
  revoke,
} from "../mcp/oauth.ts";
import { readSecrets, removeSecret, writeSecret } from "../secrets.ts";

/** What Nakara keeps about a sign-in; never a token. */
export interface OAuthRecord {
  base: string;
  resource: string;
  issuer: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  clientId: string;
  /** When the access token expires; null when the vendor gave no lifetime. */
  expiresAt: string | null;
  signedInAt: string;
  /** Why the last refresh failed: the Operator signs in again. */
  problem: string | null;
}

/** A Connector's sign-in, for the UI. */
export interface ConnectorOAuthDto {
  signedIn: boolean;
  expiresAt: string | null;
  signedInAt: string | null;
  /** Set when the sign-in no longer works: sign in again. */
  problem: string | null;
}

const ACCESS = /\{\{([A-Z][A-Z0-9_]*)_OAUTH_ACCESS\}\}/;

/** The secret base a server's OAuth header names, or null when it signs in otherwise. */
export function oauthBase(server: unknown): string | null {
  if (!server || typeof server !== "object") return null;
  const s = server as { url?: unknown; headers?: unknown };
  if (typeof s.url !== "string") return null;
  return ACCESS.exec(JSON.stringify(s.headers ?? {}))?.[1] ?? null;
}

/** A Connector name as a secret base: `my-linear` → `MY_LINEAR`. */
export function secretBase(name: string): string {
  const base = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  return /^[A-Z]/.test(base) ? base : `C_${base}`;
}

export const accessSecret = (base: string) => `${base}_OAUTH_ACCESS`;
export const refreshSecret = (base: string) => `${base}_OAUTH_REFRESH`;

export const oauthKey = (factoryId: number, name: string) =>
  `connector-oauth:${factoryId}:${name}`;
const clientKey = (issuer: string, redirectUri: string) =>
  `oauth-client:${issuer} ${redirectUri}`;

export function oauthRecord(
  store: Store,
  factoryId: number,
  name: string,
): OAuthRecord | null {
  const raw = store.getKv(oauthKey(factoryId, name));
  return raw ? (JSON.parse(raw) as OAuthRecord) : null;
}

const save = (store: Store, factoryId: number, name: string, r: OAuthRecord) =>
  store.repos.kv.setKv(oauthKey(factoryId, name), JSON.stringify(r));

export function oauthDto(
  record: OAuthRecord | null,
  stored: Record<string, string>,
): ConnectorOAuthDto {
  const signedIn = !!record && !!stored[accessSecret(record.base)];
  return {
    signedIn,
    expiresAt: signedIn ? (record?.expiresAt ?? null) : null,
    signedInAt: signedIn ? (record?.signedInAt ?? null) : null,
    problem: record?.problem ?? null,
  };
}

interface Pending {
  factoryId: number;
  name: string;
  base: string;
  resource: string;
  issuer: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  clientId: string;
  verifier: string;
  redirectUri: string;
  expires: number;
}

/** Sign-ins begun and not yet back, by state. One process holds them. */
const pending = new Map<string, Pending>();
const PENDING_MS = 10 * 60_000;

export interface OAuthOptions {
  fetch?: Fetch;
  now?: () => number;
}

/**
 * Begins a sign-in: finds the server's authorization server, registers
 * Nakara once per server and redirect URI, and returns where the Operator's
 * browser goes. `scope`: what the catalog asks for; else the server's default.
 */
export async function startSignIn(
  store: Store,
  target: {
    factoryId: number;
    name: string;
    server: { url: string; headers?: Record<string, string> };
    redirectUri: string;
    scope?: string | null;
  },
  options: OAuthOptions = {},
): Promise<string> {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const base = oauthBase(target.server);
  if (!base)
    throw new OAuthError(
      `${target.name} has no Authorization header naming a {{…_OAUTH_ACCESS}} secret.`,
    );
  const found = await discover(target.server.url, fetchFn);
  const key = clientKey(found.server.issuer, target.redirectUri);
  let clientId = store.getKv(key);
  if (!clientId) {
    clientId = await register(found.server, target.redirectUri, fetchFn);
    store.repos.kv.setKv(key, clientId);
  }
  for (const [state, p] of pending)
    if (p.expires < now()) pending.delete(state);
  const state = newState();
  const { verifier, challenge } = pkce();
  pending.set(state, {
    factoryId: target.factoryId,
    name: target.name,
    base,
    resource: found.resource,
    issuer: found.server.issuer,
    tokenEndpoint: found.server.tokenEndpoint,
    revocationEndpoint: found.server.revocationEndpoint,
    clientId,
    verifier,
    redirectUri: target.redirectUri,
    expires: now() + PENDING_MS,
  });
  return authorizeUrl({
    server: found.server,
    clientId,
    redirectUri: target.redirectUri,
    challenge,
    state,
    resource: found.resource,
    scope: target.scope ?? null,
  });
}

/**
 * Finishes a sign-in the redirect brought back: trades the code for tokens and
 * writes them to the secrets file. Throws for a state Nakara did not start, or
 * one used or expired.
 */
export async function finishSignIn(
  store: Store,
  secretsPath: string,
  back: { state: string; code: string },
  options: OAuthOptions = {},
): Promise<{ factoryId: number; name: string }> {
  const now = options.now ?? Date.now;
  const p = pending.get(back.state);
  pending.delete(back.state);
  if (!p || p.expires < now())
    throw new OAuthError(
      "This sign-in is not one Nakara started, or it was used already or took over 10 minutes. Sign in again from the Connector.",
    );
  const tokens = await exchangeCode(
    {
      tokenEndpoint: p.tokenEndpoint,
      clientId: p.clientId,
      code: back.code,
      verifier: p.verifier,
      redirectUri: p.redirectUri,
      resource: p.resource,
    },
    options.fetch ?? fetch,
    now,
  );
  await writeSecret(secretsPath, accessSecret(p.base), tokens.access);
  if (tokens.refresh)
    await writeSecret(secretsPath, refreshSecret(p.base), tokens.refresh);
  else await removeSecret(secretsPath, refreshSecret(p.base));
  const at = new Date(now()).toISOString();
  for (const name of [accessSecret(p.base), refreshSecret(p.base)])
    store.repos.secretsMeta.markSet(name, at);
  save(store, p.factoryId, p.name, {
    base: p.base,
    resource: p.resource,
    issuer: p.issuer,
    tokenEndpoint: p.tokenEndpoint,
    revocationEndpoint: p.revocationEndpoint,
    clientId: p.clientId,
    expiresAt: tokens.expiresAt,
    signedInAt: at,
    problem: null,
  });
  return { factoryId: p.factoryId, name: p.name };
}

/** How long before expiry a token is refreshed. */
const EARLY_MS = 2 * 60_000;
const inFlight = new Map<string, Promise<void>>();

/**
 * Refreshes a signed-in Connector's access token when it expires within two
 * minutes; nothing for one not signed in with OAuth. A refresh that fails
 * keeps why, and throws: sign in again.
 */
export function refreshIfDue(
  store: Store,
  secretsPath: string,
  factoryId: number,
  name: string,
  options: OAuthOptions = {},
): Promise<void> {
  const key = oauthKey(factoryId, name);
  const running = inFlight.get(key);
  if (running) return running;
  const work = (async () => {
    const now = options.now ?? Date.now;
    const record = oauthRecord(store, factoryId, name);
    if (!record) return;
    if (record.problem)
      throw new OAuthError(`Sign in to ${name} again: ${record.problem}`);
    if (!record.expiresAt || Date.parse(record.expiresAt) - now() > EARLY_MS)
      return;
    const stored = await readSecrets(secretsPath);
    const refresh = stored[refreshSecret(record.base)];
    try {
      if (!refresh)
        throw new OAuthError("its sign-in expired and has no refresh token.");
      const tokens = await refreshTokens(
        {
          tokenEndpoint: record.tokenEndpoint,
          clientId: record.clientId,
          refresh,
          resource: record.resource,
        },
        options.fetch ?? fetch,
        now,
      );
      await writeSecret(secretsPath, accessSecret(record.base), tokens.access);
      if (tokens.refresh && tokens.refresh !== refresh)
        await writeSecret(
          secretsPath,
          refreshSecret(record.base),
          tokens.refresh,
        );
      save(store, factoryId, name, {
        ...record,
        expiresAt: tokens.expiresAt,
        problem: null,
      });
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      save(store, factoryId, name, { ...record, problem });
      throw new OAuthError(`Sign in to ${name} again: ${problem}`);
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/**
 * Signs a Connector out: revokes its tokens at the vendor where it can, and
 * takes them out of the secrets file. Whether the vendor confirmed it.
 */
export async function signOut(
  store: Store,
  secretsPath: string,
  factoryId: number,
  name: string,
  options: OAuthOptions = {},
): Promise<{ revoked: boolean }> {
  const record = oauthRecord(store, factoryId, name);
  if (!record) return { revoked: false };
  const stored = await readSecrets(secretsPath).catch(
    () => ({}) as Record<string, string>,
  );
  const fetchFn = options.fetch ?? fetch;
  let revoked = false;
  for (const [secret, hint] of [
    [refreshSecret(record.base), "refresh_token"],
    [accessSecret(record.base), "access_token"],
  ] as const) {
    const token = stored[secret];
    if (token)
      revoked =
        (await revoke(
          {
            revocationEndpoint: record.revocationEndpoint,
            clientId: record.clientId,
            token,
            hint,
          },
          fetchFn,
        )) || revoked;
    await removeSecret(secretsPath, secret);
    store.repos.secretsMeta.forget(secret);
  }
  store.repos.kv.deleteKv(oauthKey(factoryId, name));
  return { revoked };
}
