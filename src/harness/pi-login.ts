// pi's login for one provider (#193): `pi auth login <provider> --no-browser`
// in NAKARA_PI_HOME. pi refuses to log in without a terminal, so it runs
// under `script`, which gives it one. What it prints (pi 1.10):
// - anthropic: "Open this URL to sign in:\n  https://claude.ai/oauth/authorize?…"
//   then "Paste the code Anthropic shows after you sign in: (code#state):",
//   waiting for the code on its input (CliLogin.submit);
// - openai-codex: "Open https://auth.openai.com/codex/device and enter code:
//   2FQU-1XGSC", then "Waiting for authentication...".
// It writes auth.json and exits 0 once signed in.
import { spawn } from "node:child_process";

import type { ParseLogin, SpawnLogin } from "./cli-login.ts";

/** A provider name as pi spells them; anything else never reaches the shell `script` runs. */
export const PI_PROVIDER = /^[a-z0-9][a-z0-9-]{0,63}$/;

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export const spawnPiLogin: SpawnLogin = (bin, home, provider) => {
  if (!provider || !PI_PROVIDER.test(provider))
    throw new Error(`"${provider}" is not a pi provider name.`);
  // shortcut: util-linux `script` (Linux); macOS's takes other flags, add them if Nakara runs there.
  return spawn(
    "script",
    ["-qfec", `${quote(bin)} auth login ${provider} --no-browser`, "/dev/null"],
    {
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: home,
        NO_COLOR: "1",
        TERM: "dumb",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are what is stripped.
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export const parsePiLogin: ParseLogin = (text) => {
  const plain = text.replace(ANSI, "");
  return {
    url: /https:\/\/\S+/.exec(plain)?.[0] ?? null,
    code:
      /enter (?:the )?code:?\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})/i.exec(plain)?.[1] ??
      null,
    paste: /\bpaste the code\b/i.test(plain),
  };
};
