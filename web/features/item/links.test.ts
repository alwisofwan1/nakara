import { expect, test } from "vitest";
import {
  canGoOnWithout,
  hasPage,
  isLive,
  isQueued,
  linkFactState,
  linkName,
  linkState,
  showsWaitsFor,
  waitingText,
  waitsForTag,
} from "./links";

const open = { merged: false, stage: "building" } as const;
const merged = { merged: true, stage: "complete" } as const;
const cancelled = { merged: false, stage: "cancelled" } as const;
const completed = { merged: false, stage: "complete" } as const;

test("a link is named as the Foreman names it; one that is gone has no page", () => {
  expect(linkName({ id: 7, factory: "ledger" })).toBe("ledger #7");
  expect(linkName({ id: 7, factory: null })).toBe("deleted Work Item #7");
  expect(linkName({ id: 0, factory: null })).toBe(
    "a Work Item lost in a rollback",
  );
  expect(hasPage({ id: 7, factory: "ledger" })).toBe(true);
  expect(hasPage({ id: 7, factory: null })).toBe(false);
});

test("Go on without it shows for a link that closed, not for an open or merged one", () => {
  expect([open, merged, cancelled, completed].map(linkState)).toEqual([
    "not merged yet",
    "merged",
    "closed without merging",
    "closed without merging",
  ]);
  expect([open, merged, cancelled, completed].map(canGoOnWithout)).toEqual([
    false,
    false,
    true,
    true,
  ]);
});

test("the header's facts name a link's state once it merged or closed, not while it is open", () => {
  expect([open, merged, cancelled, completed].map(linkFactState)).toEqual([
    null,
    "merged",
    "closed without merging",
    "closed without merging",
  ]);
});

test("Properties shows Waits for when there is a link, and hides it without one", () => {
  expect(showsWaitsFor([])).toBe(false);
  expect(showsWaitsFor([open])).toBe(true);
  expect(showsWaitsFor([merged, cancelled])).toBe(true);
});

test("the waiting note shows while an open item waits, and says when it starts or what to decide", () => {
  const item = { closed: false };
  expect(waitingText(item, [])).toBeNull();
  expect(waitingText(item, [merged, merged])).toBeNull();
  expect(waitingText({ closed: true }, [open])).toBeNull();
  expect(waitingText(item, [open])).toMatch(/when its PR merges/);
  expect(waitingText(item, [merged, open])).toMatch(/PR of each has merged/);
  expect(waitingText(item, [cancelled])).toMatch(/closed without merging/);
  expect(waitingText(item, [open, cancelled])).toMatch(/^One Work Item/);
  expect(waitingText(item, [cancelled, completed])).toMatch(
    /^2 Work Items .* each of them/,
  );
});

test("the thread list names one it waits for and counts the rest; hidden for none, and when one closed", () => {
  const link = (id: number, closed = false) => ({
    id,
    factory: "ledger",
    closed,
  });
  expect(waitsForTag([])).toBeNull();
  expect(waitsForTag([link(7)])).toBe("Waits for ledger #7");
  expect(waitsForTag([link(7), link(8), link(9)])).toBe(
    "Waits for ledger #7 and 2 more",
  );
  expect(waitsForTag([link(7), link(8, true)])).toBeNull();
});

test("a run that waits for a slot is Queued and its dot is still; a running one pulses", () => {
  const idle = { running: false, queued: false };
  const running = { running: true, queued: false };
  const queued = { running: true, queued: true };
  expect([idle, running, queued].map(isLive)).toEqual([false, true, false]);
  const item = { waitsFor: [], needsYou: { kind: "none" } };
  expect(isQueued({ ...item, agent: queued })).toBe(true);
  expect(isQueued({ ...item, agent: running })).toBe(false);
  // Something else holds it: that is what the list says.
  expect(isQueued({ ...item, agent: queued, waitsFor: [{}] })).toBe(false);
  expect(
    isQueued({ ...item, agent: queued, needsYou: { kind: "failed" } }),
  ).toBe(false);
});
