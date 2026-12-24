// Access Tokens (#242): what a client on /mcp proves it is the Operator with.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { now, Repository } from "./repository.ts";

export type AccessScope = "read" | "act";

export interface AccessToken {
  id: number;
  name: string;
  scope: AccessScope;
  /** The factory slugs it reaches; null for every factory. */
  factories: string[] | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastClient: string | null;
  revokedAt: string | null;
}

interface Row {
  id: number;
  name: string;
  hash: string;
  scope: AccessScope;
  factories: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  last_client: string | null;
  revoked_at: string | null;
}

/** Every value starts so, which tells it from the Operator token in a config file or a leak scan. */
export const TOKEN_PREFIX = "nk_";

export const hashToken = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const tokenOf = (row: Row): AccessToken => ({
  id: row.id,
  name: row.name,
  scope: row.scope,
  factories: row.factories ? (JSON.parse(row.factories) as string[]) : null,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  lastUsedAt: row.last_used_at,
  lastClient: row.last_client,
  revokedAt: row.revoked_at,
});

/** Reads and writes the access_tokens table. */
export class AccessTokenRepository extends Repository {
  /** A new token; its value is returned here only and never kept. */
  createToken(input: {
    name: string;
    scope: AccessScope;
    factories?: string[] | null;
    expiresAt?: string | null;
  }): { token: AccessToken; value: string } {
    const value = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const id = this.run(
      `INSERT INTO access_tokens (name, hash, scope, factories, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      input.name,
      hashToken(value),
      input.scope,
      input.factories?.length ? JSON.stringify(input.factories) : null,
      now(),
      input.expiresAt ?? null,
    );
    return { token: this.token(id) as AccessToken, value };
  }

  token(id: number): AccessToken | undefined {
    const row = this.get<Row>("SELECT * FROM access_tokens WHERE id = ?", id);
    return row && tokenOf(row);
  }

  /** Every token, newest first, revoked ones included. */
  tokens(): AccessToken[] {
    return this.all<Row>("SELECT * FROM access_tokens ORDER BY id DESC").map(
      tokenOf,
    );
  }

  /** Revoke a token; false when there is none or it was already revoked. */
  revokeToken(id: number): boolean {
    const before = this.token(id);
    if (!before || before.revokedAt) return false;
    this.run("UPDATE access_tokens SET revoked_at = ? WHERE id = ?", now(), id);
    return true;
  }

  /**
   * The live token a value proves, or undefined: unknown, revoked or
   * expired. The lookup is by hash; the hashes are then compared in constant
   * time, so a near miss takes as long as a hit.
   */
  verifyToken(value: string, at: Date = new Date()): AccessToken | undefined {
    if (!value.startsWith(TOKEN_PREFIX)) return undefined;
    const hash = hashToken(value);
    const row = this.get<Row>(
      "SELECT * FROM access_tokens WHERE hash = ?",
      hash,
    );
    if (!row) return undefined;
    if (!timingSafeEqual(Buffer.from(row.hash), Buffer.from(hash)))
      return undefined;
    if (row.revoked_at) return undefined;
    if (row.expires_at && row.expires_at <= at.toISOString()) return undefined;
    return tokenOf(row);
  }

  /** Mark a token used now, by `client` when the client named itself. */
  touchToken(id: number, client: string | null): void {
    this.run(
      "UPDATE access_tokens SET last_used_at = ?, last_client = COALESCE(?, last_client) WHERE id = ?",
      now(),
      client,
      id,
    );
  }
}
