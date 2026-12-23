import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import fs, { mkdtemp } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HttpBindings } from "@hono/node-server";

import { loadConfig } from "../config.ts";
import { Store } from "../db.ts";
import { GithubPoller } from "../intake/github.ts";
import { FactoryRegistry } from "../orchestrator/registry.ts";
import {
  FILE_MAX_BYTES,
  fileName,
  filesDir,
  sweepPendingFiles,
} from "../runner/attachments.ts";
import { createApp } from "./test-support.ts";

// biome-ignore lint/suspicious/noExplicitAny: JSON read field by field in assertions.
type Body = any;

const bindings = () =>
  ({ incoming: { socket: { remoteAddress: "127.0.0.1" } } }) as HttpBindings;

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
]);

async function fixture() {
  const dataDir = await mkdtemp(join(tmpdir(), "nakara-files-"));
  const config = loadConfig({
    NAKARA_DATA_DIR: dataDir,
    NAKARA_BACKUP_DIR: join(dataDir, "backups"),
  });
  const store = new Store(":memory:", { defaultBudgetUsd: 15 });
  const registry = new FactoryRegistry(store, config);
  registry.pump = async () => {};
  registry.holdReason = () => null;
  const app = createApp(
    registry,
    new GithubPoller(registry.default),
    config,
    "token",
  );
  const request = (path: string, init: RequestInit = {}) =>
    app.request(`/api${path}`, init, bindings());
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await request(path, {
      ...init,
      headers: { "content-type": "application/json", ...init.headers },
    });
    return { status: response.status, body: (await response.json()) as Body };
  };
  const upload = async (name: string, bytes: Uint8Array | string) => {
    const form = new FormData();
    form.append("file", new File([bytes], name));
    const response = await request("/conversation-files", {
      method: "POST",
      body: form,
    });
    return { status: response.status, body: (await response.json()) as Body };
  };
  const slug = store.repos.factories.defaultFactory().slug;
  return { config, store, registry, request, call, upload, slug };
}

test("an uploaded screenshot is checked by content, sent with a message, shown in the thread and served as its type", async () => {
  const f = await fixture();
  const up = await f.upload("Screen Shot.png", PNG);
  assert.equal(up.status, 201);
  assert.deepEqual(
    { ...up.body.file, id: undefined },
    {
      id: undefined,
      name: "Screen Shot.png",
      kind: "image",
      mime: "image/png",
      bytes: PNG.byteLength,
    },
  );
  const started = await f.call(`/f/${f.slug}/conversations`, {
    method: "POST",
    body: JSON.stringify({ message: "fix this", files: [up.body.file.id] }),
  });
  assert.equal(started.status, 201);
  assert.equal(started.body.message.files[0].name, "Screen Shot.png");
  assert.equal(started.body.turns.length, 1);

  const thread = await f.call(`/conversations/${started.body.conversation.id}`);
  assert.equal(thread.body.messages[0].files[0].kind, "image");
  const feed = await f.call(`/f/${f.slug}/conversations`);
  assert.equal(feed.body.conversations[0].files, 1);

  const served = await f.request(`/conversation-files/${up.body.file.id}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PNG);

  // A file already sent cannot be attached again.
  const again = await f.call(
    `/conversations/${started.body.conversation.id}/messages`,
    {
      method: "POST",
      body: JSON.stringify({ message: "and this", files: [up.body.file.id] }),
    },
  );
  assert.equal(again.status, 400);
});

test("a message of files only is titled by its first file; a text file is served as plain text", async () => {
  const f = await fixture();
  const up = await f.upload("error.log", "TypeError: x is undefined\n");
  assert.equal(up.body.file.kind, "text");
  const started = await f.call("/conversations", {
    method: "POST",
    body: JSON.stringify({ message: "", files: [up.body.file.id] }),
  });
  assert.equal(started.status, 201);
  assert.equal(started.body.conversation.title, "error.log");
  assert.equal(started.body.conversation.titleSource, "message");
  const served = await f.request(`/conversation-files/${up.body.file.id}`);
  assert.equal(served.headers.get("content-type"), "text/plain; charset=utf-8");
});

test("SVG, PDF, a binary named .txt, an empty file and an oversized file are refused by name and reason, and nothing is stored", async () => {
  const f = await fixture();
  const refused = [
    [
      "logo.svg",
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
      /logo\.svg: SVG images are not supported/,
    ],
    ["design.pdf", "%PDF-1.7", /design\.pdf: PDFs are not supported yet/],
    [
      "notes.txt",
      new Uint8Array([0x41, 0, 0x42]),
      /notes\.txt: only images and text files/,
    ],
    ["empty.txt", "", /empty\.txt: the file is empty/],
  ] as const;
  for (const [name, bytes, reason] of refused) {
    const up = await f.upload(name, bytes);
    assert.equal(up.status, 400, name);
    assert.match(up.body.error.message, reason);
  }
  const large = await f.upload(
    "big.png",
    new Uint8Array(FILE_MAX_BYTES + 200 * 1024),
  );
  assert.equal(large.status, 413);
  assert.equal(
    f.store.repos.conversationFiles.pending([1, 2, 3, 4, 5]).length,
    0,
  );
});

test("a message naming an unknown file or more than ten is refused; an empty message with no file still is", async () => {
  const f = await fixture();
  const post = (body: unknown) =>
    f.call(`/f/${f.slug}/conversations`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  assert.equal((await post({ message: "hi", files: [999] })).status, 400);
  assert.equal(
    (await post({ message: "hi", files: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }))
      .status,
    400,
  );
  assert.equal((await post({ message: "  " })).status, 400);
  assert.equal((await post({ message: "", files: [] })).status, 400);
});

test("files uploaded and never sent are swept after a day, rows and bytes", async () => {
  const f = await fixture();
  const up = await f.upload("shot.png", PNG);
  const path = join(
    filesDir(f.config.workDir),
    fileName(up.body.file.id, "shot.png"),
  );
  assert.ok(existsSync(path));
  assert.equal(await sweepPendingFiles(f.store, f.config.workDir), 0);
  assert.equal(
    await sweepPendingFiles(
      f.store,
      f.config.workDir,
      Date.now() + 25 * 60 * 60 * 1000,
    ),
    1,
  );
  assert.equal(existsSync(path), false);
  assert.equal(
    f.store.repos.conversationFiles.file(up.body.file.id),
    undefined,
  );
});

test("a swept file whose bytes cannot be removed stops no other, and the next sweep removes it (#237)", async () => {
  const f = await fixture();
  const paths = [];
  for (const name of ["stuck.png", "next.png"])
    paths.push(
      join(
        filesDir(f.config.workDir),
        fileName((await f.upload(name, PNG)).body.file.id, name),
      ),
    );
  const [stuck, next] = paths;
  assert.ok(stuck && next);
  rmSync(stuck);
  mkdirSync(stuck);
  const later = Date.now() + 25 * 60 * 60 * 1000;
  await assert.rejects(sweepPendingFiles(f.store, f.config.workDir, later));
  assert.equal(existsSync(next), false);
  rmSync(stuck, { recursive: true });
  writeFileSync(stuck, PNG);
  assert.equal(await sweepPendingFiles(f.store, f.config.workDir, later), 0);
  assert.equal(existsSync(stuck), false);
});

test("a Work Item made from a Conversation keeps a copy of every file, says so in its request and transcript, lists and serves them (#182)", async () => {
  const f = await fixture();
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const shot = await f.upload("shot.png", PNG);
  const log = await f.upload("error.log", "boom\n");
  const started = await f.call(`/f/${f.slug}/conversations`, {
    method: "POST",
    body: JSON.stringify({ message: "fix this", files: [shot.body.file.id] }),
  });
  const id = started.body.conversation.id;
  await f.call(`/conversations/${id}/messages`, {
    method: "POST",
    body: JSON.stringify({ message: "", files: [log.body.file.id] }),
  });
  const made = await f.call(`/conversations/${id}/work-items`, {
    method: "POST",
    body: JSON.stringify({
      title: "Fix the page",
      request: "The page is broken.",
      repo: null,
      spec: false,
    }),
  });
  assert.equal(made.status, 201);
  const itemId = made.body.item.id as number;
  const item = f.store.repos.items.item(itemId);
  assert.match(
    item?.request ?? "",
    new RegExp(
      `2 files attached from the Conversation, read-only in every agent's workspace at \`\\.nakara-attachments/\`: \`${shot.body.file.id}-shot\\.png\`, \`${log.body.file.id}-error\\.log\``,
    ),
  );
  const received = f.store
    .events(itemId)
    .find((e) => e.kind === "work_received");
  assert.match(
    JSON.parse(received?.payload ?? "{}").conversation,
    new RegExp(
      `fix this\\n\\[Attached image: ${shot.body.file.id}-shot\\.png\\]`,
    ),
  );
  const detail = await f.call(`/items/${itemId}`);
  assert.deepEqual(
    detail.body.files.map((x: { name: string; kind: string }) => [
      x.name,
      x.kind,
    ]),
    [
      ["shot.png", "image"],
      ["error.log", "text"],
    ],
  );
  const served = await f.request(`/items/${itemId}/files/${shot.body.file.id}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PNG);
  assert.equal((await f.request(`/items/${itemId}/files/999`)).status, 404);
});

test("a delete waits for a Work Item being made; then the Work Item keeps all it had and its page loads, and the file's address is gone (#237, V15, V19, V20)", async (t) => {
  const f = await fixture();
  assert.ok((await f.registry.default.reloadDefinition()).ok);
  const shot = await f.upload("shot.png", PNG);
  const send = (path: string, body: unknown = {}) =>
    f.call(path, { method: "POST", body: JSON.stringify(body) });
  const started = await send(`/f/${f.slug}/conversations`, {
    message: "fix this",
    files: [shot.body.file.id],
  });
  const id = started.body.conversation.id as number;
  for (const turn of started.body.turns) f.registry.default.stopRun(turn);
  f.store.repos.conversations.archive(id);
  const remove = () =>
    send(`/conversations/${id}/delete`, {
      lastMessageId:
        f.store.repos.conversations.conversation(id)?.last_message_id,
      archivedAt: f.store.repos.conversations.conversation(id)?.archived_at,
    });

  // Making it stops at the copy of the file, until released.
  const copyFile = fs.copyFile;
  t.after(() => {
    fs.copyFile = copyFile;
    syncBuiltinESMExports();
  });
  let release = () => {};
  const copying = new Promise<void>((reached) => {
    fs.copyFile = async (...args) => {
      reached();
      await new Promise<void>((go) => {
        release = go;
      });
      return copyFile(...args);
    };
  });
  syncBuiltinESMExports();
  const making = send(`/conversations/${id}/work-items`, {
    title: "Fix the page",
    request: "It is broken.",
    repo: null,
    spec: false,
  });
  await copying;
  const refused = await remove();
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /^Nakara is still finishing work/);
  release();
  const made = await making;
  assert.equal(made.status, 201);

  assert.equal((await remove()).status, 200);
  const page = await f.call(`/items/${made.body.item.id}`);
  assert.equal(page.status, 200);
  assert.equal(page.body.fromConversation, null);
  assert.equal(page.body.files.length, 1);
  const file = shot.body.file.id;
  const copy = await f.request(`/items/${made.body.item.id}/files/${file}`);
  assert.deepEqual(new Uint8Array(await copy.arrayBuffer()), PNG);
  assert.equal((await f.request(`/conversation-files/${file}`)).status, 404);
});
