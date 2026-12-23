import { afterEach, expect, test, vi } from "vitest";
import {
  ApiError,
  DELETE_BATCH,
  deleteArchivedConversations,
  type SeenConversation,
} from "./api";

// The page's own config is in its HTML, which a test has none of.
vi.mock("../app/runtime", () => ({
  factories: [],
  serverUrl: (path: string) => `http://nakara.test${path}`,
}));

const shown = (count: number): SeenConversation[] =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    lastMessageId: i + 1,
    archivedAt: "2026-01-01T00:00:00.000Z",
  }));

interface Sent {
  scope: unknown;
  conversations: SeenConversation[];
}

/** The server's answers in turn, to the bodies it was sent. */
function server(...answers: ((sent: Sent) => Response)[]) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (_: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Sent;
    sent.push(body);
    const answer = answers[sent.length - 1];
    if (!answer) throw new Error("One request too many");
    return answer(body);
  });
  return sent;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const deletes = ({ conversations }: Sent) =>
  json({ deleted: conversations.map((c) => c.id), skipped: [] });
const lost = () => {
  throw new TypeError("Failed to fetch");
};

afterEach(() => vi.unstubAllGlobals());

test("a request that fails keeps what the ones before it did, and tells no answer from never tried", async () => {
  for (const failure of [
    lost,
    () => new Response("Bad gateway", { status: 502 }),
  ]) {
    const sent = server(deletes, failure);
    const result = await deleteArchivedConversations(
      "harbor",
      shown(2 * DELETE_BATCH + 3),
    );
    expect(sent.map((s) => s.conversations.length)).toEqual([
      DELETE_BATCH,
      DELETE_BATCH,
    ]);
    expect(result.deleted).toHaveLength(DELETE_BATCH);
    expect(result.unknown).toHaveLength(DELETE_BATCH);
    expect(result.unknown[0]).toBe(DELETE_BATCH + 1);
    expect(result.untried).toEqual([1, 2, 3].map((n) => 2 * DELETE_BATCH + n));
  }
});

test("a refused request deleted nothing: a later one was not tried, the first one is the error", async () => {
  const refused = () =>
    json({ error: { code: "not_found", message: "Factory not found" } }, 404);
  server(deletes, refused);
  const result = await deleteArchivedConversations(
    "harbor",
    shown(DELETE_BATCH + 2),
  );
  expect(result.deleted).toHaveLength(DELETE_BATCH);
  expect(result.unknown).toEqual([]);
  expect(result.untried).toEqual([DELETE_BATCH + 1, DELETE_BATCH + 2]);
  server(refused);
  await expect(deleteArchivedConversations("harbor", shown(1))).rejects.toThrow(
    ApiError,
  );
});

test("the request names the archive that was confirmed and what was seen, nothing else", async () => {
  const [one] = shown(1);
  const sent = server(deletes, deletes);
  const entry = { ...one, title: "Talk", busy: false } as SeenConversation;
  await deleteArchivedConversations("harbor", [entry]);
  await deleteArchivedConversations(null, [entry]);
  expect(sent).toEqual([
    { scope: { factory: "harbor" }, conversations: [one] },
    { scope: { home: true }, conversations: [one] },
  ]);
});
