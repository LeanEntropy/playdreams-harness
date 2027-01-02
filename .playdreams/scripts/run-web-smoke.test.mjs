import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, STATE_DIR } from "./paths.mjs";
import {
  frameProgressed,
  shouldRunTouchPass,
  testsRecordFrom,
  touchCounter,
  touchVerdict,
} from "./run-web-smoke.mjs";

test("frameProgressed: numeric frame counters compare numerically", () => {
  assert.equal(frameProgressed({ frame: 10 }, { frame: 250 }), true);
  assert.equal(frameProgressed({ frame: 10 }, { frame: 10 }), false);
  assert.equal(frameProgressed({ frame: 10 }, { frame: 3 }), false);
});

test("frameProgressed: string frame counters still compare numerically", () => {
  assert.equal(frameProgressed({ frame: "10" }, { frame: "250" }), true, "not lexicographic");
});

test("frameProgressed: missing snapshots never count as progress", () => {
  assert.equal(frameProgressed(null, { frame: 5 }), false);
  assert.equal(frameProgressed({ frame: 5 }, undefined), false);
  assert.equal(frameProgressed(null, null), false);
});

test("frameProgressed: non-numeric frame falls back to snapshot inequality", () => {
  assert.equal(frameProgressed({ state: "menu" }, { state: "playing" }), true);
  assert.equal(frameProgressed({ state: "menu" }, { state: "menu" }), false, "frozen game");
});

// ── touch/input matrix (B3) ──

test("shouldRunTouchPass: mobile target or --touch, else skip", () => {
  assert.equal(shouldRunTouchPass({ targets: ["web", "android"] }), true);
  assert.equal(shouldRunTouchPass({ targets: ["ios"] }), true);
  assert.equal(shouldRunTouchPass({ targets: ["web"] }), false);
  assert.equal(shouldRunTouchPass({ targets: [] }), false);
  assert.equal(shouldRunTouchPass({ targets: [], force: true }), true);
});

test("touchCounter reads input.taps or top-level taps, else null", () => {
  assert.equal(touchCounter({ input: { taps: 3 } }), 3);
  assert.equal(touchCounter({ taps: "2" }), 2);
  assert.equal(touchCounter({ frame: 10 }), null);
  assert.equal(touchCounter(null), null);
});

test("touchVerdict: clean run without a counter passes with a note", () => {
  const v = touchVerdict({
    before: { frame: 1 },
    after: { frame: 30 },
    consoleErrors: [],
    pageErrors: [],
    gameErrors: [],
  });
  assert.equal(v.ok, true);
  assert.equal(v.counterChecked, false);
  assert.match(v.note, /double-fire not verifiable/);
});

test("touchVerdict: counter delta 1 passes, delta 2 flags DOUBLE-FIRE", () => {
  const base = { consoleErrors: [], pageErrors: [], gameErrors: [] };
  const ok = touchVerdict({
    before: { input: { taps: 4 } },
    after: { input: { taps: 5 } },
    ...base,
  });
  assert.deepEqual({ ok: ok.ok, delta: ok.delta }, { ok: true, delta: 1 });
  const dbl = touchVerdict({
    before: { input: { taps: 4 } },
    after: { input: { taps: 6 } },
    ...base,
  });
  assert.equal(dbl.ok, false);
  assert.match(dbl.note, /DOUBLE-FIRE/);
});

test("touchVerdict: an error during the tap fails even with a clean delta", () => {
  const v = touchVerdict({
    before: { input: { taps: 0 } },
    after: { input: { taps: 1 } },
    consoleErrors: ["TypeError: boom"],
    pageErrors: [],
    gameErrors: [],
  });
  assert.equal(v.ok, false);
});

// ── tool-authored `tests` record (G1 Phase 2c) ──
// The gate checks a TOP-LEVEL `tests.ok`; the --full npm-test result only ever landed in
// smoke.details.ownTests, so `tests.ok` was hand-typed. It is now derived from the run.

test("testsRecordFrom derives the tests record from the --full npm test result", () => {
  assert.deepEqual(testsRecordFrom({ ok: true, exitCode: 0, output: "..." }), {
    ok: true,
    exitCode: 0,
    source: "npm test",
  });
  assert.deepEqual(testsRecordFrom({ ok: false, exitCode: 1 }), {
    ok: false,
    exitCode: 1,
    source: "npm test",
  });
  assert.equal(testsRecordFrom(null), null, "no --full run -> no tests section is written");
});

test("a --full run records `tests` distinct from `smoke`, both freshness-stamped", () => {
  const root = makeTempDir("pd-websmoke-");
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  const now = () => new Date("2026-07-13T12:00:00.000Z");
  try {
    // what main() does, with the browser passes mocked out
    const details = {
      desktop: { ok: true },
      mobile: { ok: true },
      ownTests: { ok: true, exitCode: 0 },
    };
    writeVerifyRecord(
      "smoke",
      stampFreshness({ ok: true, url: "http://x", details }, { featureId: "F-2", now }),
      { root },
    );
    const tests = testsRecordFrom(details.ownTests);
    writeVerifyRecord("tests", stampFreshness(tests, { featureId: "F-2", now }), { root });
    const state = JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));
    assert.equal(state.smoke.ok, true);
    assert.deepEqual(state.tests, {
      ok: true,
      exitCode: 0,
      source: "npm test",
      featureId: "F-2",
      ranAt: "2026-07-13T12:00:00.000Z",
    });
    assert.notDeepEqual(state.tests, state.smoke, "the tests section is its own record");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
