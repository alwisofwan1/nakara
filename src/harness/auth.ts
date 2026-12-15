// Recognises a harness CLI's authentication failure in a run's error (#88),
// so a fresh dispatch can move to a fallback harness and the Operator hears
// that the harness needs a new login, instead of a brief failing on a login
// that will fail every run. Patterns are the CLIs' own words:
// - codex: "workspace routing discovery unauthorized (401)", "Your access
//   token could not be refreshed because your refresh token was already used.
//   Please log out and sign in again.", "unexpected status 401 Unauthorized",
//   "Not logged in";
// - claude: "Invalid API key · Please run /login", "OAuth token has expired",
//   "authentication_error", "OAuth token revoked".
// - pi: the provider's own 401 text in its errorMessage
//   (`401 {"type":"error","error":{"type":"authentication_error",…}}`), "No
//   API key found for <provider>", or Nakara's own "pi could not refresh its
//   <provider> login" before a docker run.
import type { HarnessKind } from "../definition/load.ts";

const CODEX_AUTH =
  /\b(?:unauthorized \(401\)|status 401\b|401 Unauthorized|refresh token (?:was already used|has expired|is invalid)|could not be refreshed|log out and sign in again|not logged in)/i;

const CLAUDE_AUTH =
  /(?:Invalid API key|Please run \/login|OAuth token (?:has expired|revoked|is invalid)|authentication_error|"status":\s*401\b|API Error: 401\b)/i;

const PI_AUTH =
  /(?:\b401\b|authentication_error|invalid[ _]api[ _]key|No API key found|pi could not refresh its \S+ login)/i;

/** The harnesses whose login Nakara reports; qwen runs on a local gateway with no login, pi logs in with `pi auth login`. */
export const LOGIN_HARNESSES = ["codex", "claude"] as const;
export type LoginHarness = (typeof LOGIN_HARNESSES)[number];

/** Whether a run's error says its harness refused the login. */
export function isAuthFailure(
  harness: HarnessKind | string,
  error: string | null | undefined,
): boolean {
  if (!error) return false;
  if (harness === "codex") return CODEX_AUTH.test(error);
  if (harness === "claude") return CLAUDE_AUTH.test(error);
  if (harness === "pi") return PI_AUTH.test(error);
  return false;
}

/** The kv key of the time a harness was last logged in through Nakara. */
export const loginKey = (harness: LoginHarness) => `harness:login:${harness}`;
