// GitHub webhooks (#187): the one route a request reaches without the
// Operator's token (ADR 0004, amendment). Its only proof is the HMAC of the
// raw body with the App's webhook secret; a valid delivery only wakes the
// poll, which reads GitHub with Nakara's own token. Nothing in a payload is
// acted on.
import { createHmac, timingSafeEqual } from "node:crypto";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import type { Store } from "../db.ts";
import { webhooksOn } from "../db/instance-settings.ts";
import { now } from "../db/repository.ts";

/** GitHub sends at most this much in one delivery. */
export const WEBHOOK_MAX_BYTES = 25 * 1024 * 1024;

/** The events that wake the poll (#187, Q1), as the App subscribes to them; others are recorded and ignored. */
export const WEBHOOK_EVENTS = [
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "check_suite",
  "check_run",
  "status",
  "workflow_run",
] as const;
const WAKING_EVENTS: ReadonlySet<string> = new Set(WEBHOOK_EVENTS);

/** The kv key of the last delivery, for Setup. */
export const LAST_DELIVERY = "github:webhook:last";

export interface LastDelivery {
  at: string;
  event: string;
  outcome: "woke" | "ignored" | "ping" | "repeated";
}

/** The last delivery, for Setup; null before any. */
export function lastDelivery(store: Store): LastDelivery | null {
  const raw = store.getKv(LAST_DELIVERY);
  return raw ? (JSON.parse(raw) as LastDelivery) : null;
}

/** Whether `signature` is `sha256=` + the HMAC of `body` with `secret`, in constant time. */
export function signedBy(
  secret: string,
  body: Uint8Array,
  signature: string | undefined,
): boolean {
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(signature.slice("sha256=".length), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface WebhookDeps {
  store: Store;
  /** The App's webhook secret; empty when none is set. */
  secret: () => string;
  /** Poll soon: GitHub says something changed. */
  wake: () => void;
  /** Hosts the route answers for, as every other route. */
  allowedHosts: ReadonlySet<string>;
}

/** Signatures refused since start, for Setup (#187). */
export const refusedSignatures = { count: 0 };

export function webhookRoutes({
  store,
  secret,
  wake,
  allowedHosts,
}: WebhookDeps) {
  return new Hono().post(
    "/webhooks/github",
    async (c, next) => {
      // Off, or no secret: the route does not exist for anyone.
      if (!webhooksOn(store) || !secret()) return c.text("Not found", 404);
      if (!allowedHosts.has((c.req.header("host") ?? "").toLowerCase()))
        return c.text("Forbidden: unknown Host", 403);
      return next();
    },
    bodyLimit({
      maxSize: WEBHOOK_MAX_BYTES,
      onError: (c) => c.text("Payload too large", 413),
    }),
    async (c) => {
      const body = new Uint8Array(await c.req.arrayBuffer());
      if (!signedBy(secret(), body, c.req.header("x-hub-signature-256"))) {
        refusedSignatures.count += 1;
        return c.text("Bad signature", 401);
      }
      const event = c.req.header("x-github-event") ?? "";
      const id = c.req.header("x-github-delivery") ?? "";
      const record = (outcome: LastDelivery["outcome"]) =>
        store.setKv(
          LAST_DELIVERY,
          JSON.stringify({ at: now(), event, outcome } satisfies LastDelivery),
        );
      if (id) {
        const { changes } = store.db
          .prepare(
            "INSERT OR IGNORE INTO github_deliveries (id, event, received_at) VALUES (?, ?, ?)",
          )
          .run(id, event, now());
        if (!changes) {
          record("repeated");
          return c.text("Already received", 202);
        }
      }
      if (event === "ping") {
        record("ping");
        return c.text("pong", 200);
      }
      if (!WAKING_EVENTS.has(event)) {
        record("ignored");
        return c.text("Ignored", 202);
      }
      record("woke");
      wake();
      return c.text("Accepted", 202);
    },
  );
}

/** Forget deliveries older than a week (#187); returns how many. */
export function sweepDeliveries(store: Store, at = Date.now()): number {
  return Number(
    store.db
      .prepare("DELETE FROM github_deliveries WHERE received_at < ?")
      .run(new Date(at - 7 * 24 * 60 * 60 * 1000).toISOString()).changes,
  );
}
