import assert from "node:assert/strict";
import test from "node:test";
import { createExportScheduler, EXPORT_MAX_WAIT_MS, EXPORT_IDLE_CALLBACK_TIMEOUT_MS }
  from "../../src/editor/client/export-scheduler.mjs";

function fakeClock() {
  let now = 0;
  let nextId = 0;
  const due = new Map();
  const clock = {
    now: () => now,
    setTimeout(callback, delay) { due.set(++nextId, { at: now + delay, callback }); return nextId; },
    clearTimeout(id) { due.delete(id); },
    // An idle slot never comes while typing is continuous; the timeout forces it.
    requestIdle(callback, timeout) { return clock.setTimeout(callback, timeout); },
    cancelIdle(id) { due.delete(id); },
  };
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const next = [...due].filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      due.delete(next[0]);
      now = next[1].at;
      next[1].callback();
    }
    now = end;
  }
  return { clock, advance, now: () => now };
}

test("non-stop typing still exports a recovery copy within about two seconds", () => {
  const { clock, advance, now } = fakeClock();
  const exports = [];
  const scheduler = createExportScheduler({ run: () => exports.push(now()), clock });
  let lastKeystroke = 0;
  const unexported = [];
  // Ten seconds of typing with no pause longer than 120 ms.
  for (let t = 0; t < 10_000; t += 120) {
    scheduler.touch();
    lastKeystroke = now();
    unexported.push(lastKeystroke);
    advance(120);
    while (unexported.length && exports.length && unexported[0] <= exports.at(-1)) unexported.shift();
    if (unexported.length) {
      assert.ok(now() - unexported[0] <= EXPORT_MAX_WAIT_MS + EXPORT_IDLE_CALLBACK_TIMEOUT_MS + 120,
        `a keystroke at ${unexported[0]} ms was still unexported at ${now()} ms`);
    }
  }
  assert.ok(exports.length >= 4, "exports kept happening during continuous typing");
  assert.ok(exports.length <= 6, "but not per keystroke");
});

test("a short burst exports once after the pause, and flush exports immediately", () => {
  const { clock, advance } = fakeClock();
  let runs = 0;
  const scheduler = createExportScheduler({ run: () => runs++, clock });
  scheduler.touch();
  advance(200);
  scheduler.touch();
  advance(900);
  assert.equal(runs, 0, "the pause counts from the last keystroke");
  advance(400);
  assert.equal(runs, 1);
  advance(5_000);
  assert.equal(runs, 1, "nothing owed, nothing exported");
  scheduler.touch();
  scheduler.flush();
  assert.equal(runs, 2, "blur, hide and unload export at once");
  advance(5_000);
  assert.equal(runs, 2);
  scheduler.flush();
  assert.equal(runs, 2, "flush with nothing owed does nothing");
});
