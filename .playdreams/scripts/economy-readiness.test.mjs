import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { economyReady, economyReadyVerdict } from "./economy-readiness.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ECONOMY_MODEL, SCOPE_STATE } from "./paths.mjs";
import { initState, stampGate } from "./scope-state.mjs";

const READY = {
  gddExists: true,
  gateBSatisfied: true,
  lane: "production",
  modelExists: false,
  proposed: false,
};

test("ready exactly when GDD exists + Gate B stamped + no model + not yet proposed", () => {
  assert.equal(economyReadyVerdict(READY).ready, true);
  assert.equal(economyReadyVerdict({ ...READY, gddExists: false }).ready, false);
  assert.equal(economyReadyVerdict({ ...READY, gateBSatisfied: false }).ready, false);
  assert.equal(economyReadyVerdict({ ...READY, modelExists: true }).ready, false);
  assert.equal(economyReadyVerdict({ ...READY, proposed: true }).ready, false);
});

test("prototype lane is never armed (offered at /promote instead)", () => {
  const v = economyReadyVerdict({ ...READY, lane: "prototype" });
  assert.equal(v.ready, false);
  assert.match(v.reason, /promote/);
});

test("defaults are conservative: an empty box is not ready", () => {
  assert.equal(economyReadyVerdict().ready, false);
});

test("economyReady reads the filesystem facts (GDD + ledger + model)", () => {
  const root = makeTempDir("econ-ready-");
  const now = () => "2026-07-11T00:00:00.000Z";
  let s = initState({ name: "T" }, now);
  s = stampGate(s, "A_artDirection", now);
  s = stampGate(s, "B_gdd", now);
  const statePath = join(root, SCOPE_STATE);
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(s));
  // Gate B stamped but no GDD file yet -> not ready.
  assert.equal(economyReady({ root }).ready, false);
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs", "GDD.md"), "# GDD");
  assert.equal(economyReady({ root }).ready, true);
  // A model on disk disarms the offer.
  writeFileSync(join(root, ECONOMY_MODEL), "{}");
  assert.equal(economyReady({ root }).ready, false);
  rmSync(root, { recursive: true, force: true });
});
