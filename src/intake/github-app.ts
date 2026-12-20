// Nakara's GitHub App (#187): its own read-only identity for polling GitHub,
// with its own rate limit, instead of the Operator's or the agents' token.
// The App signs a short JWT with its private key; GitHub trades that for an
// installation token per account (owner) the App is installed on, valid one
// hour. Tokens are kept until five minutes before they expire.
import { createSign, randomBytes } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface GithubAppKey {
  id: number;
  /** The App's private key, PEM. */
  pem: string;
}

export type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const API = "https://api.github.com";
/** A token is replaced this long before it expires. */
const MARGIN_MS = 5 * 60_000;
/** How long the list of installations answers before it is read again. */
const INSTALLATIONS_MS = 5 * 60_000;

const base64url = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url");

export interface Installation {
  id: number;
  account: string;
  /** `all` of the account's repositories, or only `selected` ones. */
  selection: "all" | "selected";
}

export class GithubAppTokens {
  private readonly key: GithubAppKey;
  private readonly fetch: Fetch;
  private readonly now: () => number;
  /** The last read of the installations, or why it failed: neither is asked again for a while. */
  private installationsRead:
    | { at: number; installations: Installation[] }
    | { at: number; error: Error }
    | undefined;
  /** The repositories of each `selected` installation, lower-cased. */
  private readonly selected = new Map<
    number,
    { at: number; repos: Set<string> }
  >();
  /** Each installation's token, by installation id. */
  private readonly tokens = new Map<
    number,
    { token: string; expires: number }
  >();

  constructor(
    key: GithubAppKey,
    fetchImpl: Fetch = fetch,
    now: () => number = Date.now,
  ) {
    this.key = key;
    this.fetch = fetchImpl;
    this.now = now;
  }

  /** The App's JWT: back-dated a minute for clock drift, nine minutes long. */
  jwt(): string {
    const seconds = Math.floor(this.now() / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64url(
      JSON.stringify({
        iss: String(this.key.id),
        iat: seconds - 60,
        exp: seconds + 9 * 60,
      }),
    );
    const sign = createSign("RSA-SHA256");
    sign.update(`${header}.${payload}`);
    return `${header}.${payload}.${base64url(sign.sign(this.key.pem))}`;
  }

  private async api(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<unknown> {
    const response = await this.fetch(`${API}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.jwt()}`,
        "x-github-api-version": "2022-11-28",
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error(
        `GitHub App: ${method} ${path} answered ${response.status}`,
      );
    return response.json();
  }

  /**
   * Point the App's webhook at `url`, signed with `secret` (#187). GitHub's
   * API sets the URL and secret only: the events and the hook's active flag
   * are the App's settings.
   */
  async setHook(url: string, secret: string): Promise<void> {
    await this.api("/app/hook/config", "PATCH", {
      url,
      content_type: "json",
      secret,
      insecure_ssl: "0",
    });
  }

  /** The accounts the App is installed on. */
  async installations(): Promise<Installation[]> {
    const read = this.installationsRead;
    if (read && this.now() - read.at < INSTALLATIONS_MS) {
      if ("error" in read) throw read.error;
      return read.installations;
    }
    try {
      const listed = (await this.api("/app/installations?per_page=100")) as {
        id: number;
        account: { login: string } | null;
        repository_selection?: string;
      }[];
      const installations = listed.map((i) => ({
        id: i.id,
        account: i.account?.login ?? "",
        selection:
          i.repository_selection === "selected"
            ? ("selected" as const)
            : ("all" as const),
      }));
      this.installationsRead = { at: this.now(), installations };
      return installations;
    } catch (error) {
      // A deleted or revoked App fails every read: ask again in a while, not per repository.
      const failed = error instanceof Error ? error : new Error(String(error));
      this.installationsRead = { at: this.now(), error: failed };
      throw failed;
    }
  }

  /**
   * An installation token that can read `repo` (`owner/name`): null when the
   * App is not installed on its owner, or is installed on selected
   * repositories that leave it out.
   */
  async tokenForRepo(repo: string): Promise<string | null> {
    const [owner = ""] = repo.split("/");
    const installation = await this.installationOf(owner);
    if (!installation) return null;
    const token = await this.issue(installation);
    if (installation.selection === "all") return token;
    const kept = this.selected.get(installation.id);
    let repos = kept?.repos;
    if (!kept || this.now() - kept.at >= INSTALLATIONS_MS) {
      const response = await this.fetch(
        `${API}/installation/repositories?per_page=100`,
        {
          headers: {
            accept: "application/vnd.github+json",
            authorization: `token ${token}`,
            "x-github-api-version": "2022-11-28",
          },
        },
      );
      if (!response.ok)
        throw new Error(
          `GitHub App: the repositories of ${owner}'s installation answered ${response.status}`,
        );
      const body = (await response.json()) as {
        repositories: { full_name: string }[];
      };
      repos = new Set(body.repositories.map((r) => r.full_name.toLowerCase()));
      this.selected.set(installation.id, { at: this.now(), repos });
    }
    return repos?.has(repo.toLowerCase()) ? token : null;
  }

  private async installationOf(owner: string) {
    return (await this.installations()).find(
      (i) => i.account.toLowerCase() === owner.toLowerCase(),
    );
  }

  /** An installation token for `owner`'s repositories; null when the App is not installed there. */
  async tokenFor(owner: string): Promise<string | null> {
    const installation = await this.installationOf(owner);
    return installation ? this.issue(installation) : null;
  }

  private async issue(installation: Installation): Promise<string> {
    const kept = this.tokens.get(installation.id);
    if (kept && kept.expires - this.now() > MARGIN_MS) return kept.token;
    const issued = (await this.api(
      `/app/installations/${installation.id}/access_tokens`,
      "POST",
    )) as { token: string; expires_at: string };
    this.tokens.set(installation.id, {
      token: issued.token,
      expires: Date.parse(issued.expires_at),
    });
    return issued.token;
  }
}

/** What GitHub gave for the App when it was made from its manifest. */
export interface GithubAppCredentials {
  id: number;
  slug: string;
  name: string;
  /** The App's page on GitHub. */
  url: string;
  pem: string;
  webhookSecret: string;
}

/** How long a manifest's state waits for GitHub's way back. */
const STATE_MS = 60 * 60_000;

/**
 * The App of this Nakara: its credentials in `<dataDir>/github-app.json`
 * (mode 600, outside the database and its backups), and its tokens. API and
 * poll share one, so an App made in Setup is used from the next poll on.
 */
export class GithubApp {
  readonly path: string;
  private readonly fetch: Fetch;
  private readonly now: () => number;
  private read: { mtime: number; credentials: GithubAppCredentials } | null =
    null;
  private tokenSource: { id: number; tokens: GithubAppTokens } | null = null;
  /** Why the credentials file cannot be read; null when it can or is absent. */
  private unreadable: string | null = null;
  /** Manifest states waiting for GitHub's way back, with when they expire. */
  private readonly states = new Map<string, number>();

  constructor(
    dataDir: string,
    fetchImpl: Fetch = fetch,
    now: () => number = Date.now,
  ) {
    this.path = join(dataDir, "github-app.json");
    this.fetch = fetchImpl;
    this.now = now;
  }

  /** The App's credentials; null when none was made. */
  credentials(): GithubAppCredentials | null {
    let mtime: number;
    try {
      mtime = statSync(this.path).mtimeMs;
    } catch {
      return null;
    }
    if (this.read?.mtime !== mtime)
      try {
        this.read = {
          mtime,
          credentials: JSON.parse(readFileSync(this.path, "utf8")),
        };
        this.unreadable = null;
      } catch (error) {
        this.read = null;
        this.unreadable = `${this.path} cannot be read (${error instanceof Error ? error.message : String(error)}); make the App again from Setup.`;
        return null;
      }
    return this.read.credentials;
  }

  /** Why the App's credentials cannot be read; null when they can, or none were made. */
  problem(): string | null {
    this.credentials();
    return this.unreadable;
  }

  /** The App's token source; null without an App. */
  tokens(): GithubAppTokens | null {
    const credentials = this.credentials();
    if (!credentials) return null;
    if (this.tokenSource?.id !== credentials.id)
      this.tokenSource = {
        id: credentials.id,
        tokens: new GithubAppTokens(credentials, this.fetch, this.now),
      };
    return this.tokenSource.tokens;
  }

  /**
   * The installation token for a repository (`owner/name`); null without an
   * App, without an installation on its owner, or when GitHub cannot issue
   * one, so the caller reads with the token it used before.
   */
  async tokenForRepo(repo: string): Promise<string | null> {
    const owner = repo.split("/")[0] ?? "";
    return (
      (await this.tokens()
        ?.tokenFor(owner)
        .catch(() => null)) ?? null
    );
  }

  /** A one-use state for a manifest, so only the way back it started is taken. */
  newState(): string {
    for (const [state, expires] of this.states)
      if (expires < this.now()) this.states.delete(state);
    const state = randomBytes(16).toString("hex");
    this.states.set(state, this.now() + STATE_MS);
    return state;
  }

  takeState(state: string): boolean {
    const expires = this.states.get(state);
    this.states.delete(state);
    return expires !== undefined && expires >= this.now();
  }

  /** Keep the App's webhook secret (#187), in the same mode-600 file. */
  saveWebhookSecret(secret: string): void {
    const credentials = this.credentials();
    if (!credentials) throw new Error("No GitHub App is made.");
    this.write({ ...credentials, webhookSecret: secret });
  }

  private write(credentials: GithubAppCredentials): void {
    // Written aside and renamed, so a reader never sees half a key.
    const aside = `${this.path}.${process.pid}.tmp`;
    writeFileSync(aside, `${JSON.stringify(credentials, null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(aside, this.path);
    this.read = null;
  }

  /** Trade the code GitHub's way back carries for the App's credentials, and keep them. */
  async convert(code: string): Promise<GithubAppCredentials> {
    const response = await this.fetch(
      `${API}/app-manifests/${encodeURIComponent(code)}/conversions`,
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
    if (!response.ok)
      throw new Error(
        `GitHub could not make the App (${response.status}); start again from Setup.`,
      );
    const made = (await response.json()) as {
      id: number;
      slug: string;
      name: string;
      html_url: string;
      pem: string;
      webhook_secret: string | null;
    };
    const credentials: GithubAppCredentials = {
      id: made.id,
      slug: made.slug,
      name: made.name,
      url: made.html_url,
      pem: made.pem,
      webhookSecret: made.webhook_secret ?? "",
    };
    this.write(credentials);
    return credentials;
  }
}
