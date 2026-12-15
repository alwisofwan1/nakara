// The GitHub API quota of the token Nakara polls with (#178). Reading it
// costs nothing (`GET /rate_limit` does not count against the limit), so the
// poll reads it first: below a tenth of either quota it waits for the reset
// instead of spending what agents and the Operator still need.
import { run } from "../runner/workspace.ts";

export const QUOTA = "github:quota";

export interface QuotaBucket {
  limit: number;
  remaining: number;
  /** When the quota resets. */
  reset: string;
}
export interface GithubQuota {
  core: QuotaBucket;
  graphql: QuotaBucket;
}

/** Below this share of a quota, the poll waits for its reset. */
const LOW = 0.1;

interface GhBucket {
  limit: number;
  remaining: number;
  /** Seconds since the epoch. */
  reset: number;
}

const bucket = (b: GhBucket): QuotaBucket => ({
  limit: b.limit,
  remaining: b.remaining,
  reset: new Date(b.reset * 1000).toISOString(),
});

/** The quota of the token in `env`'s GH_TOKEN, or of gh's own login without. */
export async function readGithubQuota(
  env?: Record<string, string>,
): Promise<GithubQuota> {
  const out = JSON.parse(
    await run("gh", ["api", "rate_limit"], undefined, 30_000, env),
  ) as { resources: { core: GhBucket; graphql: GhBucket } };
  return {
    core: bucket(out.resources.core),
    graphql: bucket(out.resources.graphql),
  };
}

/** Why the poll waits, naming the quota and its reset; null when it need not. */
export function quotaLow(quota: GithubQuota): string | null {
  for (const name of ["core", "graphql"] as const) {
    const b = quota[name];
    if (b.limit > 0 && b.remaining < b.limit * LOW)
      return `GitHub API quota low: ${name} ${b.remaining} of ${b.limit} left. Polling waits until ${b.reset.slice(11, 16)} UTC.`;
  }
  return null;
}
