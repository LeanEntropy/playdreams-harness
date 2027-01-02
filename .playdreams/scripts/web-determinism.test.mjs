import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertFiniteTransforms,
  DETERMINISM_SCRIPT,
  firstDifference,
  invariantVerdict,
  parseSnapshot,
} from "./web-determinism.mjs";

test("assertFiniteTransforms passes a clean snapshot", () => {
  const snap = { frame: 120, mode: "playing", entities: [{ type: "player", x: 1.5, z: -2 }] };
  assert.deepEqual(assertFiniteTransforms(snap, snap), { ok: true, offenders: [] });
});

test("assertFiniteTransforms catches a literal non-finite number", () => {
  const v = assertFiniteTransforms({ player: { vx: Number.NaN, vz: 3 } });
  assert.equal(v.ok, false);
  assert.deepEqual(v.offenders, ["player.vx = NaN"]);
});

test("assertFiniteTransforms catches Infinity and stringified non-finites", () => {
  const v = assertFiniteTransforms({ a: Number.POSITIVE_INFINITY, b: "NaN", c: "-Infinity" });
  assert.equal(v.ok, false);
  assert.equal(v.offenders.length, 3);
});

// The one that matters on the wire: renderGameToText() is JSON, and JSON.stringify
// writes NaN/Infinity as null. Without the reference snapshot a NaN velocity is
// INVISIBLE to a naive sweep.
test("assertFiniteTransforms catches the number -> null signature against a reference", () => {
  const ref = { entities: [{ type: "player", x: 360, y: 640 }] };
  const now = { entities: [{ type: "player", x: null, y: 640 }] };
  const v = assertFiniteTransforms(now, ref);
  assert.equal(v.ok, false);
  assert.match(v.offenders[0], /entities\[0\]\.x = null \(was 360/);
});

test("assertFiniteTransforms does not flag a null that was never a number", () => {
  const ref = { targetId: null, x: 1 };
  assert.equal(assertFiniteTransforms({ targetId: null, x: 1 }, ref).ok, true);
});

test("assertFiniteTransforms fails closed on an unparseable snapshot", () => {
  const v = assertFiniteTransforms(parseSnapshot("{frame: NaN}"));
  assert.equal(v.ok, false);
  assert.match(v.offenders[0], /not valid JSON/);
});

test("assertFiniteTransforms fails closed on a non-object", () => {
  assert.equal(assertFiniteTransforms(null).ok, false);
  assert.equal(assertFiniteTransforms(undefined).ok, false);
});

test("invariantVerdict: not declared is not a failure", () => {
  const v = invariantVerdict(null);
  assert.equal(v.ok, true);
  assert.equal(v.declared, false);
  assert.match(v.note, /checkInvariants/);
});

test("invariantVerdict: declared and holding passes, declared and broken fails", () => {
  assert.deepEqual(invariantVerdict([]), { ok: true, declared: true, violations: [] });
  const bad = invariantVerdict(["player peak speed 900 px/s exceeds the 400 px/s ceiling"]);
  assert.equal(bad.ok, false);
  assert.equal(bad.violations.length, 1);
});

test("invariantVerdict: a template returning the wrong type fails rather than passing", () => {
  assert.equal(invariantVerdict("all good").ok, false);
  assert.equal(invariantVerdict(7).ok, false);
});

test("firstDifference locates the divergence, -1 when identical", () => {
  assert.equal(firstDifference("abc", "abc"), -1);
  assert.equal(firstDifference('{"frame":120}', '{"frame":121}'), 11);
  assert.equal(firstDifference("abc", "abcd"), 3, "prefix -> the length of the shorter");
});

test("parseSnapshot returns {raw} rather than throwing on invalid JSON", () => {
  assert.deepEqual(parseSnapshot('{"frame":1}'), { frame: 1 });
  assert.deepEqual(parseSnapshot("nope"), { raw: "nope" });
});

test("the scripted burst uses only contract input verbs and no viewport-bound tap", () => {
  const verbs = new Set(["left", "right", "up", "down", "stop"]);
  for (const s of DETERMINISM_SCRIPT) {
    assert.ok(verbs.has(s.action), `${s.action} is not a viewport-independent contract verb`);
    assert.ok(Number.isInteger(s.ms) && s.ms > 0);
  }
});
