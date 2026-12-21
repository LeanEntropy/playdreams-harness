import assert from "node:assert/strict";
import { test } from "node:test";
import { syncEngineVersion } from "./engine-version-sync.mjs";

const V = { majorMinor: "4.7", full: "4.7.stable", bin: "/x/godot.exe" };
const deps = (over = {}) => ({
  resolve: () => V,
  disagree: () => ({ osBin: null, envBin: "/x/godot.exe", disagree: false }),
  reconcile: () => ({ changed: ["config.json", "project.godot"] }),
  templates: () => ({ ok: true, dir: "/t", expected: "4.7.stable" }),
  ...over,
});

test("aligned + templates present → no banner", () => {
  assert.equal(syncEngineVersion(deps({ reconcile: () => ({ changed: [] }) })), "");
});
test("drift → reports what it reconciled", () => {
  const out = syncEngineVersion(deps());
  assert.match(out, /\[engine\] reconciled to 4\.7/);
  assert.match(out, /config\.json/);
});
test("bin disagreement is surfaced informationally (.env wins, nothing to fix)", () => {
  const out = syncEngineVersion(
    deps({ disagree: () => ({ osBin: "/os/4.6.exe", envBin: "/env/4.7.exe", disagree: true }) }),
  );
  assert.match(out, /GODOT_BIN/);
  assert.match(out, /\/env\/4\.7\.exe/);
  assert.match(out, /ignored/i);
});
test("missing target templates → surfaced with the expected dir", () => {
  const out = syncEngineVersion(
    deps({ templates: () => ({ ok: false, dir: "/t", expected: "4.7.stable" }) }),
  );
  assert.match(out, /export templates/i);
  assert.match(out, /4\.7\.stable/);
});
test("no binary resolved → silent (empty)", () => {
  assert.equal(syncEngineVersion(deps({ resolve: () => null })), "");
});
test("an OLDER binary → a line naming both versions and the deliberate downgrade", () => {
  const out = syncEngineVersion(
    deps({ reconcile: () => ({ changed: [], older: { binary: "4.7", project: "4.8" } }) }),
  );
  assert.match(out, /OLDER/);
  assert.match(out, /4\.7/);
  assert.match(out, /4\.8/);
  assert.match(out, /\/upgrade-engine 4\.7/);
  assert.doesNotMatch(out, /reconciled to/);
});
test("a refused (below-floor) binary → says nothing was reconciled", () => {
  const out = syncEngineVersion(
    deps({
      reconcile: () => ({
        changed: [],
        refused: '[engine-version] "4.5" is below the godot minimum 4.6',
      }),
    }),
  );
  assert.match(out, /nothing reconciled/);
  assert.match(out, /below the godot minimum 4\.6/);
});

test("an untested engine line appears after a clean reconcile, never beside an OLDER binary", () => {
  const untested = () => "[engine] X";
  const ok = syncEngineVersion(deps({ reconcile: () => ({ changed: [] }), untested }));
  assert.match(ok, /^\[engine\] X$/m);
  const older = syncEngineVersion(
    deps({
      reconcile: () => ({ changed: [], older: { binary: "4.7", project: "4.8" } }),
      untested,
    }),
  );
  assert.doesNotMatch(older, /\[engine\] X/);
});

// Review M1: a reconcile that fails is surfaced on the SessionStart line, never hidden.
test("a failed reconcile → a line saying nothing changed and why; no untested line", () => {
  const out = syncEngineVersion(
    deps({
      reconcile: () => ({
        changed: [],
        failed: ".playdreams/engine-maps/godot.json: bad JSON — no store changed",
      }),
      untested: () => "[engine] X",
    }),
  );
  assert.match(out, /reconcile FAILED/);
  assert.match(out, /no store changed/);
  assert.match(out, /engine-maps\/godot\.json: bad JSON/);
  assert.doesNotMatch(out, /\[engine\] X/);
});
test("a throwing reconcile is surfaced too, and the rest of the checks still run", () => {
  const out = syncEngineVersion(
    deps({
      reconcile: () => {
        throw new Error("boom");
      },
      templates: () => ({ ok: false, dir: "/t", expected: "4.7.stable" }),
    }),
  );
  assert.match(out, /reconcile FAILED.*boom/);
  assert.match(out, /export templates/i);
});
test("the OLDER line names the explicit --downgrade flag (review M2)", () => {
  const out = syncEngineVersion(
    deps({ reconcile: () => ({ changed: [], older: { binary: "4.7", project: "4.8" } }) }),
  );
  assert.match(out, /\/upgrade-engine 4\.7 --downgrade/);
});
