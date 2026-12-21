import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIXTURE, UNITY_COPY, reference, run, serialise, threeMath } from "./spring-reference.mjs";

const saved = JSON.parse(readFileSync(FIXTURE, "utf8"));
const fresh = reference();

test("the spring reference regenerates from client/spring.js", () => {
  assert.deepEqual(fresh.settings, saved.settings);
  assert.deepEqual(fresh.nodes, saved.nodes);
  assert.deepEqual(fresh.motion, saved.motion);
  assert.deepEqual(fresh.samples.map(s => s.t), [0.25, 0.5, 1, 2]);
  for (const [i, s] of fresh.samples.entries())
    for (const k of [0, 1, 2]) assert(Math.abs(s.offset[k] - saved.samples[i].offset[k]) < 1e-9, `t=${s.t}`);
});

test("the tolerance is ten times the measured float32 drift", () => {
  const measured = saved.toleranceBasis.doubleVsFloat32MaxTipDiffM;
  assert(measured > 0);
  assert.equal(saved.toleranceBasis.factor, 10);
  assert.equal(saved.toleranceM, Number((10 * measured).toPrecision(3)));
  assert.equal(fresh.toleranceM, saved.toleranceM);
  // The collider is in contact, so the constraint path is part of what the ports must match.
  assert(saved.toleranceBasis.colliderEffectM > saved.toleranceM);
});

test("sample offsets agree with the solver's own tip report", () => {
  for (const s of fresh.samples) assert(Math.abs(Math.hypot(...s.offset) - s.distance) < 1e-8);
  // The tail actually moved: a tolerance this small cannot pass a solver at rest.
  assert(fresh.samples.every(s => s.distance > 10 * fresh.toleranceM));
});

test("a changed solver parameter leaves the tolerance band", () => {
  const stiffer = run({ settings: { ...fresh.settings, stiffness: fresh.settings.stiffness * 1.2 } });
  const drift = Math.max(...stiffer.samples.map((s, i) =>
    Math.hypot(...s.offset.map((v, k) => v - fresh.samples[i].offset[k]))));
  assert(drift > fresh.toleranceM);
});

test("the shim follows three: unit-vector rotations and slerp", () => {
  const T = threeMath();
  const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(1, 0, 0));
  const v = new T.Vector3(0, 1, 0).applyQuaternion(q);
  assert(Math.abs(v.x - 1) < 1e-12 && Math.abs(v.y) < 1e-12);
  const half = new T.Quaternion().slerp(q, 0.5);
  assert(Math.abs(half.angleTo(new T.Quaternion()) - Math.PI / 4) < 1e-12);
});

test("the Unity EditMode test reads the same reference bytes", () => {
  assert.equal(readFileSync(UNITY_COPY, "utf8"), readFileSync(FIXTURE, "utf8"));
  assert.equal(readFileSync(FIXTURE, "utf8"), serialise(saved));
});
