// Codex's device login, run by Nakara for the Operator (#88). The CLI prints
// a link and a one-time code, then waits until someone enters the code there
// and signs in, and writes auth.json into CODEX_HOME. That needs no callback
// to this host, so it works behind Cloudflare Access. One login runs at a
// time; it ends when the CLI does, when cancelled, or after 15 minutes (the
// code's own lifetime).
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

export type CodexLoginStatus =
  | "idle"
  | "starting"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface CodexLoginDto {
  status: CodexLoginStatus;
  /** Where to enter the code, once the CLI printed it. */
  url: string | null;
  code: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** Why it failed, from the CLI's output. */
  error: string | null;
}

/** Starts `codex login --device-auth` with CODEX_HOME set; replaceable in tests. */
export type SpawnLogin = (codexBin: string, codexHome: string) => ChildProcess;

const spawnLogin: SpawnLogin = (bin, home) =>
  spawn(bin, ["login", "--device-auth"], {
    env: { ...process.env, CODEX_HOME: home, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are what is stripped.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const URL_RE = /https:\/\/\S+/;
const CODE_RE = /^\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})\s*$/m;

/** The link and the code in what the CLI printed so far. */
export function parseDeviceLogin(text: string): {
  url: string | null;
  code: string | null;
} {
  const plain = text.replace(ANSI, "");
  return {
    url: URL_RE.exec(plain)?.[0] ?? null,
    code: CODE_RE.exec(plain)?.[1] ?? null,
  };
}

export const LOGIN_TIMEOUT_MS = 15 * 60_000;

export class CodexLogin {
  private state: CodexLoginDto = {
    status: "idle",
    url: null,
    code: null,
    startedAt: null,
    endedAt: null,
    error: null,
  };
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;

  private readonly codexBin: string;
  private readonly codexHome: string;
  /** Called once a login succeeded. */
  private readonly onLoggedIn: () => void;
  private readonly spawnIt: SpawnLogin;
  private readonly timeoutMs: number;

  constructor(opts: {
    codexBin: string;
    codexHome: string;
    onLoggedIn: () => void;
    spawn?: SpawnLogin;
    timeoutMs?: number;
  }) {
    this.codexBin = opts.codexBin;
    this.codexHome = opts.codexHome;
    this.onLoggedIn = opts.onLoggedIn;
    this.spawnIt = opts.spawn ?? spawnLogin;
    this.timeoutMs = opts.timeoutMs ?? LOGIN_TIMEOUT_MS;
  }

  read(): CodexLoginDto {
    return { ...this.state };
  }

  /** Starts a login, or returns the one already running. */
  start(): CodexLoginDto {
    if (this.child) return this.read();
    this.state = {
      status: "starting",
      url: null,
      code: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      error: null,
    };
    let out = "";
    let child: ChildProcess;
    try {
      mkdirSync(this.codexHome, { recursive: true, mode: 0o700 });
      child = this.spawnIt(this.codexBin, this.codexHome);
    } catch (e) {
      this.end("failed", e instanceof Error ? e.message : String(e));
      return this.read();
    }
    this.child = child;
    const take = (chunk: Buffer) => {
      out = `${out}${chunk.toString()}`.slice(-20_000);
      if (this.state.status !== "starting") return;
      const { url, code } = parseDeviceLogin(out);
      if (url && code)
        this.state = { ...this.state, status: "waiting", url, code };
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (e) => this.end("failed", e.message, child));
    child.on("close", (code) => {
      if (this.child !== child) return;
      if (code === 0) {
        this.end("succeeded", null, child);
        this.onLoggedIn();
      } else
        this.end(
          "failed",
          lastLine(out) ?? `codex login exited with code ${code}`,
          child,
        );
    });
    this.timer = setTimeout(() => {
      this.end("failed", "The code expired before the login finished.", child);
      child.kill("SIGTERM");
    }, this.timeoutMs);
    this.timer.unref?.();
    return this.read();
  }

  /** Stops a running login; its code stops working with it. */
  cancel(): CodexLoginDto {
    const child = this.child;
    if (child) {
      this.end("cancelled", null, child);
      child.kill("SIGTERM");
    }
    return this.read();
  }

  private end(
    status: CodexLoginStatus,
    error: string | null,
    child?: ChildProcess,
  ) {
    if (child && this.child !== child) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.child = null;
    this.state = {
      ...this.state,
      status,
      error,
      endedAt: new Date().toISOString(),
      // A finished login's code is no use to anyone.
      ...(status !== "succeeded" && { code: null }),
    };
  }
}

/** The last line the CLI printed that says something, without colour. */
function lastLine(text: string): string | null {
  return (
    text
      .replace(ANSI, "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("WARNING: proceeding"))
      .at(-1) ?? null
  );
}
