// A harness CLI's login, run by Nakara for the Operator: Codex's device login
// (#88) and pi's (#193). The CLI prints a link, and either a one-time code to
// enter there or a prompt for the code the sign-in page shows, which the
// Operator pastes back (`submit`). Then it writes its login and exits. That
// needs no callback to this host, so it works behind Cloudflare Access. One
// login runs at a time; it ends when the CLI does, when cancelled, or after
// 15 minutes (a device code's own lifetime).
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

export type CliLoginStatus =
  | "idle"
  | "starting"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface CliLoginDto {
  status: CliLoginStatus;
  /** The provider signed in to (pi); null for codex. */
  provider: string | null;
  /** Where to sign in, once the CLI printed it. */
  url: string | null;
  /** The device code to enter there, when the CLI gave one. */
  code: string | null;
  /** The CLI waits for the code the sign-in page shows, pasted back. */
  paste: boolean;
  startedAt: string | null;
  endedAt: string | null;
  /** Why it failed, from the CLI's output. */
  error: string | null;
}

/** Starts the CLI's login; replaceable in tests. */
export type SpawnLogin = (
  bin: string,
  home: string,
  provider: string | null,
) => ChildProcess;

/** What the CLI printed so far says: where to sign in, a code, and whether it waits for a paste. */
export type ParseLogin = (text: string) => {
  url: string | null;
  code: string | null;
  paste: boolean;
};

const spawnCodexLogin: SpawnLogin = (bin, home) =>
  spawn(bin, ["login", "--device-auth"], {
    env: { ...process.env, CODEX_HOME: home, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are what is stripped.
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const URL_RE = /https:\/\/\S+/;
const CODE_RE = /^\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})\s*$/m;

/** The link and the code in what codex printed so far. */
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

const IDLE: CliLoginDto = {
  status: "idle",
  provider: null,
  url: null,
  code: null,
  paste: false,
  startedAt: null,
  endedAt: null,
  error: null,
};

export class CliLogin {
  private state: CliLoginDto = IDLE;
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** What the Operator pasted: the terminal echoes it, so it is cut from any error shown. */
  private pasted: string | null = null;

  private readonly bin: string;
  private readonly home: string;
  /** Called once a login succeeded. */
  private readonly onLoggedIn: () => void;
  private readonly spawnIt: SpawnLogin;
  private readonly parse: ParseLogin;
  private readonly timeoutMs: number;

  constructor(opts: {
    bin: string;
    home: string;
    onLoggedIn: () => void;
    spawn?: SpawnLogin;
    parse?: ParseLogin;
    timeoutMs?: number;
  }) {
    this.bin = opts.bin;
    this.home = opts.home;
    this.onLoggedIn = opts.onLoggedIn;
    this.spawnIt = opts.spawn ?? spawnCodexLogin;
    this.parse =
      opts.parse ?? ((text) => ({ ...parseDeviceLogin(text), paste: false }));
    this.timeoutMs = opts.timeoutMs ?? LOGIN_TIMEOUT_MS;
  }

  read(): CliLoginDto {
    return { ...this.state };
  }

  /** Starts a login, or returns the one already running. */
  start(provider: string | null = null): CliLoginDto {
    if (this.child) return this.read();
    this.state = {
      ...IDLE,
      status: "starting",
      provider,
      startedAt: new Date().toISOString(),
    };
    this.pasted = null;
    let out = "";
    let child: ChildProcess;
    try {
      mkdirSync(this.home, { recursive: true, mode: 0o700 });
      child = this.spawnIt(this.bin, this.home, provider);
    } catch (e) {
      this.end("failed", e instanceof Error ? e.message : String(e));
      return this.read();
    }
    this.child = child;
    const take = (chunk: Buffer) => {
      out = `${out}${chunk.toString()}`.slice(-20_000);
      if (this.state.status !== "starting") return;
      const { url, code, paste } = this.parse(out);
      if (url && (code || paste))
        this.state = { ...this.state, status: "waiting", url, code, paste };
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", (e) => this.end("failed", e.message, child));
    child.on("close", (code) => {
      if (this.child !== child) return;
      if (code === 0) {
        this.end("succeeded", null, child);
        this.onLoggedIn();
      } else {
        const said = lastLine(out) ?? `the login exited with code ${code}`;
        this.end(
          "failed",
          this.pasted ? said.replaceAll(this.pasted, "…") : said,
          child,
        );
      }
    });
    this.timer = setTimeout(() => {
      this.end("failed", "The code expired before the login finished.", child);
      child.kill("SIGTERM");
    }, this.timeoutMs);
    this.timer.unref?.();
    return this.read();
  }

  /** Hands the CLI the code the sign-in page showed, once, while it waits for one. */
  submit(text: string): CliLoginDto {
    const stdin = this.child?.stdin;
    if (!stdin || !this.state.paste || !text.trim()) return this.read();
    this.pasted = text.trim();
    // A carriage return is Enter for a prompt in raw mode as in line mode.
    stdin.write(`${this.pasted}\r`);
    this.state = { ...this.state, paste: false };
    return this.read();
  }

  /** Stops a running login; its code stops working with it. */
  cancel(): CliLoginDto {
    const child = this.child;
    if (child) {
      this.end("cancelled", null, child);
      child.kill("SIGTERM");
    }
    return this.read();
  }

  private end(
    status: CliLoginStatus,
    error: string | null,
    child?: ChildProcess,
  ) {
    if (child && this.child !== child) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.child = null;
    this.pasted = null;
    this.state = {
      ...this.state,
      status,
      error,
      paste: false,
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
      .split(/\r?\n|\r/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l &&
          !l.startsWith("WARNING: proceeding") &&
          !l.startsWith("Session terminated"),
      )
      .at(-1) ?? null
  );
}
