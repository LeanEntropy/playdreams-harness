import assert from "node:assert/strict";
import { test } from "node:test";
import {
  balancingRequired,
  balancingSheet,
  initState,
  setBalancingRequired,
} from "./scope-state.mjs";

const now = () => "2026-09-19T00:00:00.000Z";

test("a new project is born under the balancing rule", () => {
  const s = initState({ name: "X" }, now);
  assert.equal(balancingRequired(s), true);
  assert.equal(balancingSheet(s), null);
});

test("a project written before the field existed reads as NOT required (grandfathered)", () => {
  assert.equal(balancingRequired({ schemaVersion: 1 }), false);
  assert.equal(balancingRequired(null), false);
  assert.equal(balancingSheet({ schemaVersion: 1 }), null);
});

test("setBalancingRequired flips required on and records an alternate sheet path", () => {
  const s = setBalancingRequired({ schemaVersion: 1 }, { sheet: "design/tuning.csv" }, now);
  assert.equal(balancingRequired(s), true);
  assert.equal(balancingSheet(s), "design/tuning.csv");
});

test("setBalancingRequired with no sheet leaves any existing pointer untouched", () => {
  const base = setBalancingRequired({}, { sheet: "a.csv" }, now);
  const again = setBalancingRequired(base, {}, now);
  assert.equal(balancingSheet(again), "a.csv");
});

test("balancingSheet ignores blank/non-string pointers", () => {
  assert.equal(balancingSheet({ balancing: { sheet: "   " } }), null);
  assert.equal(balancingSheet({ balancing: { sheet: 5 } }), null);
});
