import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, MILESTONES, SCOPE_STATE } from "./paths.mjs";
import { VFX_PLAN, vfxReady, vfxReadyVerdict } from "./vfx-readiness.mjs";

// --- pure verdict ---

test("vfxReadyVerdict: no signal -> not ready (quiet)", () => {
  const v = vfxReadyVerdict({});
  assert.equal(v.ready, false);
  assert.match(v.reason, /no core-loop-works signal/);
});

test("vfxReadyVerdict: a done feature arms the offer", () => {
  assert.equal(vfxReadyVerdict({ featureDone: true }).ready, true);
});

test("vfxReadyVerdict: a verified feature arms the offer", () => {
  assert.equal(vfxReadyVerdict({ featureVerified: true }).ready, true);
});

test("vfxReadyVerdict: a logged milestone arms the offer", () => {
  const v = vfxReadyVerdict({ milestoneCount: 2 });
  assert.equal(v.ready, true);
  assert.match(v.reason, /2 milestone/);
});

test("vfxReadyVerdict: an existing plan silences the offer even with a works-signal", () => {
  const v = vfxReadyVerdict({ featureDone: true, planExists: true });
  assert.equal(v.ready, false);
  assert.match(v.reason, /already exists/);
});

// --- fs-backed read ---

function tmp() {
  return makeTempDir("ph-vfxready-");
}
const write = (root, rel, body) => {
  mkdirSync(join(root, dirname(rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

test("vfxReady: empty project is not ready", () => {
  const root = tmp();
  try {
    assert.equal(vfxReady({ root }).ready, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vfxReady: a done feature in scope-state -> ready; adding a plan silences it", () => {
  const root = tmp();
  try {
    write(
      root,
      SCOPE_STATE,
      JSON.stringify({ schemaVersion: 1, feature: { id: "f1", status: "done" } }),
    );
    assert.equal(vfxReady({ root }).ready, true);
    write(root, VFX_PLAN, JSON.stringify({ version: 1, moments: [] }));
    assert.equal(vfxReady({ root }).ready, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vfxReady: a verified feature (smoke + capture) -> ready", () => {
  const root = tmp();
  try {
    write(
      root,
      FEATURE_VERIFY,
      JSON.stringify({ smoke: { ok: true }, capture: { pngPath: "screenshots/x.png" } }),
    );
    assert.equal(vfxReady({ root }).ready, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vfxReady: a logged milestone -> ready", () => {
  const root = tmp();
  try {
    write(root, MILESTONES, JSON.stringify({ phase: "first-playable" }) + "\n");
    assert.equal(vfxReady({ root }).ready, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- lane-aware (prototype fast path) ---

test("vfxReady: a milestones log holding only brief-approved -> not ready", () => {
  const root = tmp();
  try {
    write(root, MILESTONES, `${JSON.stringify({ phase: "brief-approved" })}\n`);
    const v = vfxReady({ root });
    assert.equal(v.ready, false);
    assert.match(v.reason, /no core-loop-works signal/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vfxReady: only first-playable and later phases count as milestones", () => {
  const root = tmp();
  try {
    const lines = ["brief-approved", "first-playable", "promoted"].map((phase) =>
      JSON.stringify({ phase }),
    );
    write(root, MILESTONES, `${lines.join("\n")}\n`);
    assert.match(vfxReady({ root }).reason, /2 milestone/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("vfxReadyVerdict: prototype lane defers to /promote even with a works-signal", () => {
  const v = vfxReadyVerdict({ featureDone: true, lane: "prototype" });
  assert.equal(v.ready, false);
  assert.match(v.reason, /prototype lane.*\/promote/);
});

test("vfxReady: prototype lane -> no nudge; production lane unchanged", () => {
  const root = tmp();
  try {
    write(root, MILESTONES, `${JSON.stringify({ phase: "first-playable" })}\n`);
    write(root, SCOPE_STATE, JSON.stringify({ schemaVersion: 1, lane: "prototype" }));
    assert.equal(vfxReady({ root }).ready, false);
    write(root, SCOPE_STATE, JSON.stringify({ schemaVersion: 1, lane: "production" }));
    assert.equal(vfxReady({ root }).ready, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
