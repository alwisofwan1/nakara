// Harness logins for the Settings page and the Inbox (#88): whether a
// harness's last run failed on its login, and Codex's device login.
import type { Store } from "../db.ts";
import {
  isAuthFailure,
  LOGIN_HARNESSES,
  type LoginHarness,
  loginKey,
} from "../harness/auth.ts";
import type { CodexLogin, CodexLoginDto } from "../harness/codex-login.ts";

export interface LoginFailureDto {
  runId: number;
  itemId: number;
  /** When the run ended. */
  at: string;
  error: string;
}

export interface HarnessLoginDto {
  harness: LoginHarness;
  /** Its last run failed on the login, after its last login through Nakara. */
  failure: LoginFailureDto | null;
  /** When it was last logged in through Nakara. */
  loggedInAt: string | null;
  /** Codex's device login; null for a harness Nakara cannot log in. */
  login: CodexLoginDto | null;
}

/** The harness's login failure, when its last ended run failed on one and no login came after. */
export function loginFailure(
  store: Store,
  harness: LoginHarness,
): LoginFailureDto | null {
  const run = store.lastEndedRun(harness);
  if (!run?.ended_at || run.status !== "failed") return null;
  if (!isAuthFailure(harness, run.error)) return null;
  const loggedInAt = store.getKv(loginKey(harness));
  if (loggedInAt && loggedInAt >= run.ended_at) return null;
  return {
    runId: run.id,
    itemId: run.item_id,
    at: run.ended_at,
    error: run.error ?? "",
  };
}

export function readLogins(
  store: Store,
  codex: CodexLogin | null,
): HarnessLoginDto[] {
  return LOGIN_HARNESSES.map((harness) => ({
    harness,
    failure: loginFailure(store, harness),
    loggedInAt: store.getKv(loginKey(harness)) ?? null,
    login: harness === "codex" && codex ? codex.read() : null,
  }));
}

/** Records a login through Nakara: earlier login failures no longer count. */
export function markLoggedIn(store: Store, harness: LoginHarness) {
  store.setKv(loginKey(harness), new Date().toISOString());
}
