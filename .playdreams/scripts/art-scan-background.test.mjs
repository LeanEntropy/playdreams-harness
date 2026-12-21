// The background scan's scheduler under two real host conditions:
//   - a connected session long-polls GET /api/link/<id>/poll without pause; that standing
//     connection is not a user action, so an otherwise idle Studio still finishes its scan
//   - Rescan (resumeScan({ force: true })) arriving while an older pass runs is never acknowledged
//     by that pass: the NEXT pass carries force, and a failed forced pass keeps the request
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { startBackgroundScan } from "./art-registry-background.mjs";
import { createScanGate, isBackgroundRequest, trackRequest } from "./art-scan-gate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimer: (fn, ms) => {
      const h = { fn, ms };
      timers.push(h);
      return h;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h);
      if (i >= 0) timers.splice(i, 1);
    },
    fire: () => timers.shift()?.fn(),
  };
}
const tick = () => new Promise((r) => setImmediate(r));

test("a link's poll is background; its chat and action calls are user work", () => {
  const poll = { method: "GET", url: "/api/link/lnk_a1/poll?timeout=25000", headers: {} };
  assert.equal(isBackgroundRequest(poll), true);
  assert.equal(isBackgroundRequest({ ...poll, method: "POST" }), false);
  assert.equal(isBackgroundRequest({ ...poll, url: "/api/link/lnk_a1/chat/read" }), false);
  assert.equal(isBackgroundRequest({ ...poll, url: "/api/link/lnk_a1/action/studio_open" }), false);
  assert.equal(isBackgroundRequest({ ...poll, url: "/api/link/lnk_a1/poll/x" }), false);
});

test("a session long-polling without pause never halts the scan; a chat call still does", () => {
  let t = 0;
  const gate = createScanGate({ now: () => t });
  const { timers, setTimer, clearTimer, fire } = fakeTimers();
  let outstanding = null;
  const poll = () => {
    const res = new EventEmitter();
    trackRequest(
      gate,
      { method: "GET", url: "/api/link/lnk_s/poll?timeout=25000", headers: {} },
      res,
    );
    outstanding = res;
  };
  poll();
  let passes = 0;
  const runPass = () => {
    passes += 1;
    return { complete: passes === 3, progress: { passes } };
  };
  const bg = startBackgroundScan(makeTempDir("art-bg-poll-"), {
    gate,
    idleMs: 750,
    setTimer,
    clearTimer,
    unref: false,
    runPass,
    everyMs: 10,
  });
  for (let i = 0; i < 20 && bg.active(); i++) {
    t += 1000;
    outstanding.emit("finish"); // the poll answers and the client re-issues it at once
    poll();
    assert.equal(gate.busy(), false, "an outstanding link poll is not in flight user work");
    fire();
  }
  assert.equal(passes, 3, "the scan made progress and completed while the link kept polling");
  assert.equal(bg.active(), false);
  assert.equal(timers.length, 0);

  const chat = new EventEmitter();
  trackRequest(gate, { method: "POST", url: "/api/link/lnk_s/chat/reply", headers: {} }, chat);
  assert.equal(gate.preempt(), true, "a link's chat reply is real work: the scan yields");
  chat.emit("finish");
  assert.equal(gate.preempt(), false);
});

function controlledPasses() {
  const opts = [];
  const pending = [];
  const runPass = (_home, o) => {
    opts.push(o);
    return new Promise((resolve) => pending.push(resolve));
  };
  return { opts, runPass, answer: (state) => pending.shift()(state) };
}

test("Rescan during a running delta pass: the next pass is forced, not silently dropped", async () => {
  const { setTimer, clearTimer, fire } = fakeTimers();
  const p = controlledPasses();
  const bg = startBackgroundScan(makeTempDir("art-bg-force-"), {
    setTimer,
    clearTimer,
    unref: false,
    runPass: p.runPass,
    keepAliveMs: 5000,
  });
  fire();
  assert.deepEqual(p.opts[0], { budgetMs: 300 }, "the first pass is a delta pass");
  bg.resumeScan({ force: true }); // Rescan while that pass runs
  p.answer({ complete: false, preempted: true });
  await tick();
  fire();
  assert.equal(p.opts[1].force, true, "the older pass did not acknowledge the Rescan");
  p.answer({ complete: false, error: "ERROR" });
  await tick();
  fire();
  assert.equal(p.opts[2].force, true, "a failed forced pass keeps the request");
  p.answer({ complete: false });
  await tick();
  fire();
  assert.equal(p.opts[3].force, undefined, "acknowledged once a forced pass ran cleanly");
  bg.resumeScan({ force: true });
  p.answer({ complete: true }); // the scan completes, but a Rescan is owed: no keep-alive wait
  await tick();
  fire();
  assert.equal(p.opts[4].force, true);
  bg.stop();
});

test("Rescan during the completing pass of a one-shot loop runs the forced pass before finishing", async () => {
  const { setTimer, clearTimer, fire } = fakeTimers();
  const p = controlledPasses();
  const bg = startBackgroundScan(makeTempDir("art-bg-final-"), {
    setTimer,
    clearTimer,
    unref: false,
    runPass: p.runPass,
  });
  fire();
  bg.resumeScan({ force: true });
  p.answer({ complete: true });
  await tick();
  assert.equal(bg.active(), true, "not finished: the Rescan is still owed");
  fire();
  assert.equal(p.opts[1].force, true);
  p.answer({ complete: true });
  assert.equal((await bg.done).complete, true);
  assert.equal(bg.active(), false);
});
