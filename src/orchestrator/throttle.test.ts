import assert from "node:assert/strict";
import { test } from "node:test";

import { Throttle } from "./throttle.ts";

test("a throttle runs at once when idle, then at most once per interval, and flush runs what is pending", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let text = "";
  const sent: string[] = [];
  const throttle = new Throttle(() => sent.push(text), 50);

  text = "H";
  throttle.call();
  assert.deepEqual(sent, ["H"]);

  // Many calls within one interval become one, carrying the latest state.
  for (const piece of ["e", "l", "l", "o"]) {
    text += piece;
    throttle.call();
  }
  assert.deepEqual(sent, ["H"]);
  t.mock.timers.tick(50);
  assert.deepEqual(sent, ["H", "Hello"]);

  // Nothing pending: no extra send.
  t.mock.timers.tick(200);
  assert.deepEqual(sent, ["H", "Hello"]);

  // Flush sends what is pending now and cancels the timer.
  t.mock.timers.tick(10);
  text += "!";
  throttle.call();
  text += "!";
  throttle.call();
  assert.deepEqual(sent, ["H", "Hello", "Hello!"]);
  throttle.flush();
  assert.deepEqual(sent, ["H", "Hello", "Hello!", "Hello!!"]);
  t.mock.timers.tick(100);
  assert.equal(sent.length, 4);
  // Flush with nothing pending sends nothing.
  throttle.flush();
  assert.equal(sent.length, 4);
});
