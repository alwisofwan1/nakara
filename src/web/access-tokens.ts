// Access Tokens for /mcp (#242): list, make and revoke. These are JSON API
// routes, so only the Operator's own proof reaches them, never an Access
// Token (Q1). A new token's value is in the create answer only.
import { Hono } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";

import type { Store } from "../db.ts";

/** Where clients reach /mcp: publicUrl's, or null for the browser's own address. */
export const mcpUrl = (publicUrl: string | undefined) =>
  publicUrl ? `${publicUrl.replace(/\/$/, "")}/mcp` : null;

const apiError = (code: string, message: string) => ({
  error: { code, message },
});

const createBody = z.object({
  name: z.string().trim().min(1).max(80),
  scope: z.enum(["read", "act"]),
  /** Factory slugs; omitted or empty, every factory (Q2). */
  factories: z.array(z.string().min(1)).max(100).optional(),
  /** When it stops working; omitted, never. */
  expiresAt: z.iso.datetime().optional(),
});

const idParam = validator("param", (value, c) => {
  const parsed = z
    .object({ id: z.coerce.number().int().positive() })
    .safeParse(value);
  if (!parsed.success)
    return c.json(apiError("invalid", "Invalid token id"), 400);
  return parsed.data;
});

export function accessTokenRoutes(store: Store, publicUrl?: string) {
  return new Hono()
    .get("/", (c) =>
      c.json(
        {
          tokens: store.repos.accessTokens.tokens(),
          mcpUrl: mcpUrl(publicUrl),
        },
        200,
      ),
    )
    .post(
      "/",
      validator("json", (value, c) => {
        const parsed = createBody.safeParse(value);
        if (!parsed.success)
          return c.json(
            apiError(
              "invalid",
              parsed.error.issues[0]?.message ?? "Invalid token",
            ),
            400,
          );
        return parsed.data;
      }),
      (c) => {
        const body = c.req.valid("json");
        const unknown = (body.factories ?? []).filter(
          (slug) => !store.repos.factories.factory(slug),
        );
        if (unknown.length)
          return c.json(
            apiError("invalid", `No factory ${unknown.join(", ")}`),
            400,
          );
        if (body.expiresAt && body.expiresAt <= new Date().toISOString())
          return c.json(apiError("invalid", "The expiry has passed"), 400);
        const made = store.repos.accessTokens.createToken(body);
        return c.json(made, 201);
      },
    )
    .delete("/:id", idParam, (c) => {
      const { id } = c.req.valid("param");
      if (!store.repos.accessTokens.token(id))
        return c.json(apiError("not_found", "Token not found"), 404);
      store.repos.accessTokens.revokeToken(id);
      return c.json({ token: store.repos.accessTokens.token(id) }, 200);
    });
}
