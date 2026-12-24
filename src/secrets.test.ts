import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  pickSecrets,
  readSecrets,
  removeSecret,
  writeSecret,
} from "./secrets.ts";

test("the store is a mode 600 dotenv file; anything looser is refused", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-secrets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "secrets.env");
  assert.deepEqual(await readSecrets(path), {});
  await writeFile(path, "# Linear\nLINEAR_KEY=lin-1\nSENTRY_TOKEN='s 2'\n", {
    mode: 0o640,
  });
  await assert.rejects(
    readSecrets(path),
    /group or others \(mode 640\).*chmod 600/,
  );
  await chmod(path, 0o600);
  assert.deepEqual(await pickSecrets(path, ["SENTRY_TOKEN"]), {
    SENTRY_TOKEN: "s 2",
  });
  await assert.rejects(
    pickSecrets(path, ["LINEAR_KEY", "SLACK_TOKEN", "PAGER_KEY"]),
    /secrets SLACK_TOKEN, PAGER_KEY not in/,
  );
});

test("writeSecret keeps other lines and mode 600; removeSecret takes one name out", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nakara-secrets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "data", "secrets.env");
  await writeSecret(path, "SENTRY_TOKEN", "sntrys_1");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await chmod(path, 0o600);
  await writeFile(path, "# Linear\nLINEAR_KEY=lin-1\nSENTRY_TOKEN=old\n", {
    mode: 0o600,
  });
  await writeSecret(path, "SENTRY_TOKEN", 'it\'s a "new" one');
  await writeSecret(path, "PG_URL", "postgres://u:p@h/db?x=1 #2");
  assert.equal(
    await readFile(path, "utf8"),
    "# Linear\nLINEAR_KEY=lin-1\nSENTRY_TOKEN=`it's a \"new\" one`\nPG_URL='postgres://u:p@h/db?x=1 #2'\n",
  );
  assert.deepEqual(await readSecrets(path), {
    LINEAR_KEY: "lin-1",
    SENTRY_TOKEN: `it's a "new" one`,
    PG_URL: "postgres://u:p@h/db?x=1 #2",
  });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await removeSecret(path, "SENTRY_TOKEN");
  assert.deepEqual(Object.keys(await readSecrets(path)), [
    "LINEAR_KEY",
    "PG_URL",
  ]);
  // No temporary file is left beside it.
  assert.deepEqual(await readdir(join(dir, "data")), ["secrets.env"]);
  await assert.rejects(writeSecret(path, "bad-name", "x"), /not a secret name/);
  await assert.rejects(writeSecret(path, "A", "x\ny"), /one line/);
  await assert.rejects(writeSecret(path, "A", "'\"`"), /cannot hold/);
  await chmod(path, 0o644);
  await assert.rejects(writeSecret(path, "A", "x"), /group or others/);
});
