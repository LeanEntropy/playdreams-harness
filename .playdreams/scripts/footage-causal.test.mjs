import assert from "node:assert/strict";
import test from "node:test";
import {
  cadence,
  classifyComponent,
  coincidence,
  componentSignals,
  findAbsences,
  idleAutonomy,
  idleWindows,
  markMirrorPairs,
  stepEvents,
  transience,
} from "./footage-causal.mjs";

const FPS = 5;
// A series of {atS, ink, diff}. `inkAt(i)` gives the structural occupancy at frame i;
// `diff` is derived so the two change channels agree, as they do in the real pass.
function series(n, inkAt) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const ink = inkAt(i);
    out.push({
      atS: Number((i / FPS).toFixed(3)),
      ink,
      mean: 100,
      diff: i === 0 ? 0 : Math.abs(ink - inkAt(i - 1)),
    });
  }
  return out;
}

const box = (x, y, w, h) => ({ x, y, w, h });

test("stepEvents splits a series into gains and losses above a tolerance", () => {
  const s = series(6, (i) => [0, 0, 100, 100, 0, 0][i]);
  const ev = stepEvents(s, "ink", 10);
  assert.deepEqual(ev.up, [0.4]);
  assert.deepEqual(ev.down, [0.8]);
  assert.deepEqual(ev.all, [0.4, 0.8]);
});

test("coincidence is directional: `before` means the reference must PRECEDE", () => {
  assert.equal(coincidence([1, 2, 3], [1.1, 2.1], { windowS: 0.3 }).fraction, 0.667);
  assert.equal(
    coincidence([2], [1.8], { windowS: 0.5, before: true }).fraction,
    1,
    "ref precedes -> caused",
  );
  assert.equal(
    coincidence([2], [2.4], { windowS: 0.5, before: true }).fraction,
    0,
    "ref follows -> not caused",
  );
});

test("idleWindows finds the stretches where autonomy is even askable", () => {
  assert.deepEqual(idleWindows([1, 2, 3], { startS: 0, endS: 10, minIdleS: 1.6 }), [
    { from: 3, to: 10 },
  ]);
  assert.deepEqual(idleWindows([], { startS: 0, endS: 1, minIdleS: 1.6 }), [], "too short to ask");
});

test("idleAutonomy reports UNDECIDABLE rather than guessing when the clip never rests", () => {
  const idles = [{ from: 0, to: 20 }];
  const timerish = idleAutonomy([1, 2, 3, 4, 5, 6], idles, { totalS: 20, minTotalIdleS: 6 });
  assert.equal(timerish.decidable, true);
  assert.equal(timerish.changesInIdle, 6);
  assert.equal(timerish.share, 1, "it changed in idle time at its full overall rate");
  const cramped = idleAutonomy([1, 2], [{ from: 0, to: 3 }], { totalS: 20, minTotalIdleS: 6 });
  assert.equal(cramped.decidable, false, "3s of idle time cannot settle the question");
});

test("transience separates a value that sticks from pixels that are restored", () => {
  const sticks = series(20, (i) => (i < 10 ? 100 : 200));
  const passing = series(30, (i) => (i % 10 === 0 ? 200 : 100));
  assert.ok(transience(sticks, "ink", { settleS: 1, tol: 10, fps: FPS }).share < 0.3);
  assert.ok(transience(passing, "ink", { settleS: 1, tol: 10, fps: FPS }).share > 0.7);
});

test("cadence measures regularity and refuses an answer below three events", () => {
  assert.equal(cadence([1, 2, 3, 4, 5]).cv, 0, "a metronome");
  assert.ok(cadence([1, 1.1, 5, 5.2, 12]).cv > 0.5, "bursty");
  assert.equal(cadence([1, 2]).cv, null);
});

// --- the four questions -------------------------------------------------------

const ctxOf = (actionEvents, clearEvents, endS) => ({
  actionEvents,
  clearEvents,
  idles: idleWindows(actionEvents, { startS: 0, endS }),
  fps: FPS,
});

test("a component that changes on a metronome through action-free time is a TIMER", () => {
  // Ticks every second for 20s; the board never acts.
  const comp = {
    series: series(100, (i) => 1000 - Math.floor(i / 5) * 50),
    box: box(0.4, 0.02, 0.15, 0.03),
  };
  const ctx = ctxOf([], [], 20);
  const sig = componentSignals(comp, ctx);
  const v = classifyComponent(comp, sig, ctx);
  assert.equal(v.type, "timer");
  assert.match(v.evidence, /action-free time/);
  assert.ok(v.confidence >= 0.7);
});

test("a component that changes only when the board acts is an ACTION-DRIVEN READOUT", () => {
  const acts = [2, 4, 6, 8, 10, 12];
  const comp = {
    series: series(100, (i) => 100 + acts.filter((t) => t * FPS <= i).length * 50),
    box: box(0.42, 0.05, 0.2, 0.04),
  };
  const ctx = ctxOf(acts, [], 20);
  const sig = componentSignals(comp, ctx);
  const v = classifyComponent(comp, sig, ctx);
  assert.equal(v.type, "action-driven-readout");
  assert.ok(sig.actionResponse >= 0.3, "it answers the board, which a button does not");
  assert.match(v.evidence, /answered/);
});

test("a component that FILLS after a tile leaves the board is the TRAY, and its count is confirmed", () => {
  const clears = [2, 5, 8];
  const comp = {
    series: series(100, (i) => 100 + clears.filter((t) => t * FPS <= i).length * 200),
    box: box(0.24, 0.1, 0.52, 0.09),
    slots: { count: 4 },
  };
  const ctx = ctxOf([2, 5, 8], clears, 20);
  const v = classifyComponent(comp, componentSignals(comp, ctx), ctx);
  assert.equal(v.type, "tray-shelf");
  assert.match(v.evidence, /AFTER a tile left the board/);
  assert.match(v.evidence, /holds 4 items/);
});

test("a tray verdict is RETRACTED when the component turns out not to be countable", () => {
  const clears = [2, 5, 8];
  const comp = {
    series: series(100, (i) => 100 + clears.filter((t) => t * FPS <= i).length * 200),
    box: box(0.24, 0.1, 0.52, 0.09),
  };
  const ctx = ctxOf([2, 5, 8], clears, 20);
  const sig = componentSignals(comp, ctx);
  assert.equal(classifyComponent(comp, sig, ctx).type, "tray-shelf");
  assert.notEqual(
    classifyComponent(comp, sig, { ...ctx, suppress: ["tray-shelf"] }).type,
    "tray-shelf",
  );
});

test("a component that never changes is STATIC CHROME, and one things merely fly over is too", () => {
  const ctx = ctxOf([1, 2, 3], [], 20);
  const still = { series: series(100, () => 500), box: box(0.02, 0.04, 0.11, 0.05) };
  assert.equal(classifyComponent(still, componentSignals(still, ctx), ctx).type, "static-chrome");
  const sweptOver = {
    series: series(100, (i) => (i % 10 === 0 ? 900 : 500)),
    box: box(0.02, 0.04, 0.11, 0.05),
  };
  const v = classifyComponent(sweptOver, componentSignals(sweptOver, ctx), ctx);
  assert.equal(v.type, "static-chrome");
  assert.match(v.evidence, /holds no state of its own/);
});

test("a component the evidence does not separate stays UNKNOWN, with the numbers that failed", () => {
  // Six changes that STICK (so not transient), at irregular intervals (so not a
  // timer), with the board never acting (so no readout) — and too many to be static.
  const at = [5, 7, 30, 33, 55, 58];
  const comp = {
    series: series(60, (i) => 500 + at.filter((k) => i >= k).length * 100),
    box: box(0.3, 0.3, 0.1, 0.05),
  };
  const ctx = ctxOf([], [], 12);
  const v = classifyComponent(comp, componentSignals(comp, ctx), ctx);
  assert.equal(v.type, "unknown");
  assert.match(v.evidence, /no rule separated it/);
  assert.ok(v.confidence <= 0.3, "an unknown never carries a confident number");
});

// --- symmetry and absences ----------------------------------------------------

test("markMirrorPairs records the symmetry always, and awards `button` only when both halves are static", () => {
  const pair = (type) => [
    { id: "a", type, confidence: 0.6, evidence: "e", box: box(0.0, 0.04, 0.13, 0.06) },
    { id: "b", type, confidence: 0.6, evidence: "e", box: box(0.87, 0.04, 0.13, 0.06) },
  ];
  const statics = markMirrorPairs(pair("static-chrome"));
  assert.deepEqual(
    statics.map((c) => c.type),
    ["button", "button"],
  );
  assert.equal(statics[0].mirrorOf, "b");
  const readouts = markMirrorPairs(pair("action-driven-readout"));
  assert.deepEqual(
    readouts.map((c) => c.type),
    ["action-driven-readout", "action-driven-readout"],
  );
  assert.match(readouts[0].symmetry, /mirrored about the screen centre line by b/);
});

test("findAbsences distinguishes ABSENT from UNDETERMINED for a timer", () => {
  const withIdle = [
    {
      id: "c1",
      type: "action-driven-readout",
      signals: {
        changeCount: 40,
        idle: { decidable: true, idleS: 80, changesInIdle: 2, share: 0.05 },
        cadence: { cv: 1.9 },
      },
    },
  ];
  const [timer] = findAbsences(withIdle, ["timer"]);
  assert.equal(timer.found, false);
  assert.ok(!timer.undetermined);
  assert.match(timer.evidence, /80s of action-free time/);

  const noIdle = [
    {
      id: "c1",
      type: "action-driven-readout",
      signals: {
        changeCount: 40,
        idle: { decidable: false, idleS: 2, changesInIdle: 0, share: 0 },
        cadence: { cv: 1.1 },
      },
    },
  ];
  const [undet] = findAbsences(noIdle, ["timer"]);
  assert.equal(undet.undetermined, true);
  assert.match(undet.evidence, /absence of a timer is NOT established/);
});

test("findAbsences reports a mirrored pair that failed the button test rather than saying nothing", () => {
  const comps = [
    { id: "a", type: "action-driven-readout", mirrorOf: "b" },
    { id: "b", type: "action-driven-readout", mirrorOf: "a" },
  ];
  const [btn] = findAbsences(comps, ["button"]);
  assert.match(btn.evidence, /1 mirrored pair/);
  assert.match(btn.evidence, /a, b/);
});
