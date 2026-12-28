import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Decision, DecisionQueue, UNDO_MS } from "./decision-queue";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const log: string[] = [];
  const queue = new DecisionQueue({
    held: ({ key }) => log.push(`held ${key}`),
    released: () => log.push("released"),
    confirmed: async ({ key }) => log.push(`confirmed ${key}`),
    refused: async ({ key }) => log.push(`refused ${key}`),
  });
  const sent: string[] = [];
  const decision = (key: string, more: Partial<Decision> = {}): Decision => ({
    key,
    doing: "",
    done: "",
    about: "",
    send: async ({ keepalive }) =>
      void sent.push(keepalive ? `${key} keepalive` : key),
    ...more,
  });
  return { log, queue, sent, decision };
}

describe("DecisionQueue", () => {
  it("sends once, after the time to undo, and settles after the reload", async () => {
    const { log, queue, sent, decision } = setup();
    expect(queue.decide(decision("a"))).toBe(true);
    expect(queue.decide(decision("a"))).toBe(false);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(sent).toEqual([]);
    expect([...queue.pending]).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    queue.flush();
    expect(sent).toEqual(["a"]);
    expect(log).toEqual(["held a", "released", "confirmed a"]);
    expect(queue.pending.size).toBe(0);
  });

  it("sends nothing after an undo", async () => {
    const { queue, sent, decision } = setup();
    const onUndo = vi.fn();
    queue.decide(decision("a", { onUndo }));
    queue.undo("another");
    expect(queue.pending.size).toBe(1);
    queue.undo("a");
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    queue.flush(true);
    expect(sent).toEqual([]);
    expect(onUndo).toHaveBeenCalledOnce();
    expect(queue.pending.size).toBe(0);
  });

  it("sends the one before when another is decided", async () => {
    const { queue, sent, decision } = setup();
    queue.decide(decision("a"));
    queue.decide(decision("b"));
    expect(sent).toEqual(["a"]);
    // The first is out of reach of an undo.
    queue.undo("a");
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(sent).toEqual(["a", "b"]);
  });

  it("sends at once with keepalive when the page goes away", async () => {
    const { queue, sent, decision } = setup();
    queue.decide(decision("a"));
    queue.flush(true);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(sent).toEqual(["a keepalive"]);
  });

  it("lets a refused one wait again", async () => {
    const { log, queue, decision } = setup();
    const onRefused = vi.fn();
    queue.decide(
      decision("a", { send: () => Promise.reject(new Error()), onRefused }),
    );
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(log.at(-1)).toBe("refused a");
    expect(onRefused).toHaveBeenCalledOnce();
    expect(queue.pending.size).toBe(0);
  });
});
