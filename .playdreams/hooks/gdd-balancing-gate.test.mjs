import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BASE_HEADER } from "../scripts/balancing-validate.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { runBalancingGate } from "./gdd-balancing-gate.mjs";

const VALID = `${BASE_HEADER.join(",")}\nmovement,speed,5,tiles,int,\n`;

function project({ state, gdd = false, sheet = null, altSheet = null, config = null } = {}) {
  const dir = makeTempDir("bgate-");
  const write = (rel, body) => {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  };
  if (state) write(".playdreams/var/state/scope-state.json", JSON.stringify(state));
  if (config) write(".playdreams/config.json", JSON.stringify(config));
  if (gdd) write("docs/GDD.md", "# GDD\n");
  if (sheet) write("docs/balancing.csv", sheet);
  if (altSheet) write(altSheet.path, altSheet.body);
  return dir;
}

const REQUIRED = { lane: "production", balancing: { required: true, sheet: null } };

test("no ledger => skip (not a harness project)", () => {
  const r = runBalancingGate({ cwd: project({}) });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /no scope ledger/);
});

test("prototype lane => skip (gate is production-only)", () => {
  const cwd = project({ state: { lane: "prototype", balancing: { required: true } }, gdd: true });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /production-only/);
});

test("grandfathered (required:false) => skip even with a GDD and no sheet", () => {
  const cwd = project({ state: { lane: "production", balancing: { required: false } }, gdd: true });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /grandfathered/);
});

test("required but no balancing field at all => grandfathered skip", () => {
  const cwd = project({ state: { lane: "production" }, gdd: true });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /grandfathered/);
});

test("required + no GDD => skip (nothing to balance yet)", () => {
  const cwd = project({ state: REQUIRED, gdd: false });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /no docs\/GDD/);
});

test("required + GDD + no sheet => BLOCK", () => {
  const cwd = project({ state: REQUIRED, gdd: true });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /docs\/balancing\.csv/);
});

test("required + GDD + valid canonical sheet => skip", () => {
  const cwd = project({ state: REQUIRED, gdd: true, sheet: VALID });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /present and valid/);
});

test("required + GDD + INVALID canonical sheet => block with validation reason", () => {
  const cwd = project({ state: REQUIRED, gdd: true, sheet: "system,parameter\nmovement,speed\n" });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /does not validate/);
});

test("existing sheet under another name via scope-state pointer => skip", () => {
  const cwd = project({
    state: { lane: "production", balancing: { required: true, sheet: "design/tuning.csv" } },
    gdd: true,
    altSheet: { path: "design/tuning.csv", body: "anything at all" },
  });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /pointer/);
});

test("existing sheet via config.balancingSheet pointer => skip", () => {
  const cwd = project({
    state: REQUIRED,
    gdd: true,
    config: { balancingSheet: "balance.csv" },
    altSheet: { path: "balance.csv", body: "legacy sheet" },
  });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, false);
  assert.match(r.skipReason, /pointer/);
});

test("a pointer to a MISSING file falls through to the canonical check (blocks when none)", () => {
  const cwd = project({
    state: { lane: "production", balancing: { required: true, sheet: "nope.csv" } },
    gdd: true,
  });
  const r = runBalancingGate({ cwd });
  assert.equal(r.block, true);
});
