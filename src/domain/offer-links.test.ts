import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_OFFERED, offerWaits } from "./offer-links.ts";

const waits = (...rest: unknown[]) =>
  offerWaits(rest.map((waitsFor) => ({ waitsFor })));

test("an entry waits for the earlier ones it names, for none with [], and for the one above it without", () => {
  assert.deepEqual(offerWaits([]), { ok: true, waits: [] });
  assert.deepEqual(waits(undefined, undefined), {
    ok: true,
    waits: [[1], [2]],
  });
  assert.deepEqual(waits([], [1], [3, 2]), {
    ok: true,
    waits: [[], [1], [3, 2]],
  });
});

test("itself, a later entry, 0, a fraction, a string, one named twice and no list are refused, naming the entry and the value", () => {
  for (const [bad, reason] of [
    [[3], /Entry 3 cannot wait for itself \(3\)/],
    [[4], /Entry 3 cannot wait for 4\./],
    [[0], /Entry 3 cannot wait for 0\./],
    [[-1], /Entry 3 cannot wait for -1\./],
    [[1.5], /Entry 3 cannot wait for 1\.5\./],
    [["1"], /Entry 3 cannot wait for "1"\./],
    [[null], /Entry 3 cannot wait for null\./],
    [[1, 1], /Entry 3 cannot wait for entry 1 twice/],
    ["1", /Entry 3 cannot wait for "1"\./],
    [null, /Entry 3 cannot wait for null\./],
  ] as const) {
    const result = waits([1], bad, [1]);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.match(result.ok ? "" : result.reason, reason);
  }
});

test("an offer holds 8 entries, not 9", () => {
  assert.equal(MAX_OFFERED, 8);
  const seven = Array.from({ length: 7 }, () => []);
  assert.equal(waits(...seven).ok, true);
  const nine = waits(...seven, []);
  assert.match(nine.ok ? "" : nine.reason, /at most 8 .* has 9/);
});
