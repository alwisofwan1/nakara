// Setup's GitHub App (#187): make it from a manifest in one click, take
// GitHub's way back, and say which factory repositories it covers. Never
// answers with the App's key or webhook secret.
import { randomBytes } from "node:crypto";

import { Hono } from "hono";
import { validator } from "hono/validator";

import type { Config } from "../config.ts";
import { saveWebhooks, webhooksOn } from "../db/instance-settings.ts";
import type { GithubApp } from "../intake/github-app.ts";
import type { FactoryRegistry } from "../orchestrator/registry.ts";
import { lastDelivery, refusedSignatures, WEBHOOK_EVENTS } from "./webhooks.ts";

/** Read only: the poll reads GitHub, never writes (agents write with their own token). */
export const APP_PERMISSIONS = {
  metadata: "read",
  contents: "read",
  issues: "read",
  pull_requests: "read",
  checks: "read",
  statuses: "read",
  actions: "read",
} as const;

const ORGANIZATION = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function githubAppRoutes(
  registry: FactoryRegistry,
  config: Config,
  githubApp: GithubApp,
  /** Set the poll's pace from the settings, so a webhook change takes at once. */
  retimePoll: (() => void) | null = null,
) {
  const store = registry.store;
  const hookUrl = config.publicUrl
    ? `${config.publicUrl.replace(/\/$/, "")}/webhooks/github`
    : null;
  return (
    new Hono()
      .get("/", async (c) => {
        const credentials = githubApp.credentials();
        const repositories = [
          ...new Set(
            registry.factories.flatMap(
              (f) =>
                f.definition?.factory.repositories.map(
                  (r) => `${r.owner}/${r.name}`,
                ) ?? [],
            ),
          ),
        ];
        let installations: string[] = [];
        let error: string | null = githubApp.problem();
        const covered = new Map<string, boolean>();
        const tokens = githubApp.tokens();
        if (credentials && tokens)
          try {
            installations = (await tokens.installations()).map(
              (i) => i.account,
            );
            // By repository: an installation may cover selected ones only.
            for (const repo of repositories)
              covered.set(repo, (await tokens.tokenForRepo(repo)) !== null);
          } catch (e) {
            error = e instanceof Error ? e.message : String(e);
          }
        return c.json({
          app: credentials && {
            id: credentials.id,
            slug: credentials.slug,
            name: credentials.name,
            url: credentials.url,
          },
          installUrl: credentials
            ? `https://github.com/apps/${credentials.slug}/installations/new`
            : null,
          installations,
          repositories: repositories.map((repo) => ({
            repo,
            covered: covered.get(repo) ?? false,
          })),
          // Webhooks (#187): never the secret, only whether one is set.
          webhooks: {
            on: webhooksOn(store),
            url: hookUrl,
            secret: Boolean(credentials?.webhookSecret),
            lastDelivery: lastDelivery(store),
            refused: refusedSignatures.count,
            events: WEBHOOK_EVENTS,
            settingsUrl: credentials
              ? `https://github.com/settings/apps/${credentials.slug}/permissions`
              : null,
          },
          error,
        });
      })
      // Turn webhooks on or off (#187). On: a secret (made once), the App's
      // webhook pointed at the public URL, then the setting.
      .put(
        "/webhooks",
        validator("json", (value, c) => {
          const on = (value as { on?: unknown } | null)?.on;
          if (typeof on !== "boolean")
            return c.json(
              {
                error: {
                  code: "invalid_input",
                  message: "Send { on: true | false }.",
                },
              },
              400,
            );
          return { on };
        }),
        async (c) => {
          const { on } = c.req.valid("json");
          if (on) {
            const credentials = githubApp.credentials();
            const tokens = githubApp.tokens();
            if (!credentials || !tokens)
              return c.json(
                {
                  error: {
                    code: "no_app",
                    message: "Make the GitHub App first.",
                  },
                },
                409,
              );
            if (!hookUrl)
              return c.json(
                {
                  error: {
                    code: "no_public_url",
                    message:
                      "Webhooks need NAKARA_PUBLIC_URL: the address GitHub can reach Nakara at.",
                  },
                },
                409,
              );
            const secret =
              credentials.webhookSecret || randomBytes(32).toString("hex");
            try {
              await tokens.setHook(hookUrl, secret);
            } catch (e) {
              return c.json(
                {
                  error: {
                    code: "github",
                    message: `GitHub refused the webhook: ${e instanceof Error ? e.message : String(e)}`,
                  },
                },
                502,
              );
            }
            if (secret !== credentials.webhookSecret)
              githubApp.saveWebhookSecret(secret);
          }
          saveWebhooks(store, on);
          retimePoll?.();
          return c.json({ on }, 200);
        },
      )
      .post(
        "/manifest",
        validator("json", (value, c) => {
          const raw = (value as { organization?: unknown } | null)
            ?.organization;
          const organization =
            typeof raw === "string" && raw.trim() ? raw.trim() : null;
          if (organization && !ORGANIZATION.test(organization))
            return c.json(
              {
                error: {
                  code: "invalid_input",
                  message: `${organization} is not a GitHub organization name.`,
                },
              },
              400,
            );
          return { organization };
        }),
        async (c) => {
          const { organization } = c.req.valid("json");
          // Where GitHub sends the browser back: Nakara's own URL as the browser sees it.
          const host = c.req.header("host") ?? new URL(c.req.url).host;
          const proto =
            c.req.header("x-forwarded-proto") ??
            new URL(c.req.url).protocol.replace(":", "");
          const root = config.publicUrl
            ? config.publicUrl.replace(/\/$/, "")
            : `${proto}://${host}${config.basePath}`;
          const state = githubApp.newState();
          const manifest = {
            // GitHub App names are unique on GitHub and at most 34 characters.
            name: `Nakara ${organization ?? host.split(":")[0]}`.slice(0, 34),
            url: root,
            redirect_url: `${root}/api/github-app/callback`,
            public: false,
            default_permissions: APP_PERMISSIONS,
            // Webhooks (#187): subscribed from the start, so turning them on
            // needs no ticking; GitHub reaches the hook only at a public URL.
            default_events: WEBHOOK_EVENTS,
            ...(config.publicUrl && {
              hook_attributes: {
                url: `${config.publicUrl.replace(/\/$/, "")}/webhooks/github`,
                active: true,
              },
            }),
          };
          return c.json({
            action: organization
              ? `https://github.com/organizations/${organization}/settings/apps/new?state=${state}`
              : `https://github.com/settings/apps/new?state=${state}`,
            manifest: JSON.stringify(manifest),
            state,
          });
        },
      )
      .get("/callback", async (c) => {
        const code = c.req.query("code") ?? "";
        const state = c.req.query("state") ?? "";
        if (!code || !githubApp.takeState(state))
          return c.text(
            "This link back from GitHub is not one Nakara started, or it was used already. Start again from Setup.",
            400,
          );
        try {
          await githubApp.convert(code);
        } catch (e) {
          return c.text(e instanceof Error ? e.message : String(e), 502);
        }
        return c.redirect(`${config.basePath}/setup?github-app=created`, 302);
      })
  );
}
