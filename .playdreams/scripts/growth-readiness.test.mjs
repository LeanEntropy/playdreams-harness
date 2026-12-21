import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { growthReady, growthReadyVerdict } from "./growth-readiness.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { GROWTH_MODEL, SCOPE_STATE } from "./paths.mjs";
import { initState, stampGate } from "./scope-state.mjs";

const READY = {
  gddExists: true,
  gateBSatisfied: true,
  lane: "production",
  modelExists: false,
  proposed: false,
};

test("ready exactly when GDD exists + Gate B stamped + no model + not yet proposed", () => {
  assert.equal(growthReadyVerdict(READY).ready, true);
  assert.equal(growthReadyVerdict({ ...READY, gddExists: false }).ready, false);
  assert.equal(growthReadyVerdict({ ...READY, gateBSatisfied: false }).ready, false);
  assert.equal(growthReadyVerdict({ ...READY, modelExists: true }).ready, false);
  assert.equal(growthReadyVerdict({ ...READY, proposed: true }).ready, false);
});

test("prototype lane is never armed (offered at /promote instead)", () => {
  const v = growthReadyVerdict({ ...READY, lane: "prototype" });
  assert.equal(v.ready, false);
  assert.match(v.reason, /promote/);
});

test("an empty box is not ready (conservative default)", () => {
  assert.equal(growthReadyVerdict().ready, false);
});

test("growthReady reads the filesystem facts (GDD + ledger + model)", () => {
  const root = makeTempDir("growth-ready-");
  try {
    const now = () => "2026-07-24T00:00:00.000Z";
    let s = initState({ name: "T" }, now);
    s = stampGate(s, "A_artDirection", now);
    s = stampGate(s, "B_gdd", now);
    const statePath = join(root, SCOPE_STATE);
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(s));
    // Gate B stamped but no GDD file yet -> not ready.
    assert.equal(growthReady({ root }).ready, false);
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs", "GDD.md"), "# GDD");
    assert.equal(growthReady({ root }).ready, true);
    // A model on disk disarms the offer.
    mkdirSync(dirname(join(root, GROWTH_MODEL)), { recursive: true });
    writeFileSync(join(root, GROWTH_MODEL), "{}");
    assert.equal(growthReady({ root }).ready, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
