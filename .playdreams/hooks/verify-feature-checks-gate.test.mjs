// The turn-end gate owes a fresh `featureChecks` section when the active feature's contract lists
// required checks (feature-checks.mjs writes it). Freshness is the same rule as the other sections:
// the active feature id and a ranAt after the verify epoch; plus the contract's current revision.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stampFreshness, writeVerifyRecord } from "../scripts/feature-verify-record.mjs";
import { contract, scenarioCheck } from "../scripts/lib/feature-checks-fixture.mjs";
import { colourPng } from "../scripts/lib/reference-stage-fixture.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { SCOPE_STATE } from "../scripts/paths.mjs";
import { featureChecksRequirement } from "../scripts/verify-feature-checks.mjs";
import { runVerifyGate } from "./verify-feature-gate.mjs";

const FID = "F-BLOOM";

function project({ checks = [scenarioCheck()], startedAt = "2026-11-02T10:00:00Z" } = {}) {
  const root = makeTempDir("vfc-gate-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine: "godot", gameDir: "." }));
  w("project.godot", "[application]\n");
  w("shots/cap.png", colourPng(1));
  if (checks) w(`docs/features/${FID}.contract.json`, JSON.stringify(contract(checks)));
  const png = path.join(root, "shots", "cap.png");
  const at = () => new Date("2026-11-02T11:00:00Z");
  const base = { featureId: FID, now: at };
  writeVerifyRecord("smoke", stampFreshness({ ok: true }, base), { root });
  writeVerifyRecord("tests", stampFreshness({ ok: true }, base), { root });
  writeVerifyRecord("capture", stampFreshness({ pngPath: png }, { ...base, root, pngPath: png }), {
    root,
  });
  w(
    SCOPE_STATE,
    JSON.stringify({
      lane: "production",
      stage: "implementation",
      engine: { engine: "godot" },
      feature: { id: FID, status: "done", startedAt },
    }),
  );
  const record = (over = {}, ranAt = "2026-11-02T11:00:00Z") =>
    writeVerifyRecord(
      "featureChecks",
      stampFreshness(
        {
          ok: true,
          feature: FID,
          contractRevision: 2,
          referenceId: null,
          snapshotDigest: "d",
          results: [{ check: "bloom.sequence", status: "pass" }],
          ...over,
        },
        { featureId: FID, now: () => new Date(ranAt) },
      ),
      { root },
    );
  const gate = () => runVerifyGate({ cwd: root, env: { GODOT_BIN: "/g/godot" } });
  return { root, record, gate };
}

test("a contract with required checks owes featureChecks; none recorded blocks with the command", () => {
  const { gate } = project();
  const r = gate();
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /featureChecks: no record/);
  assert.match(r.payload.reason, /feature-checks\.mjs run --feature/);
});

test("a fresh passing featureChecks record passes the gate", () => {
  const { record, gate } = project();
  record();
  assert.equal(gate().block, false);
});

test("a record from before the verify epoch, for another feature, or an older contract revision blocks", () => {
  const p = project();
  p.record({}, "2026-11-02T09:00:00Z");
  assert.match(p.gate().payload.reason, /before the current verify epoch/);
  p.record({ feature: "F-OTHER" });
  assert.match(p.gate().payload.reason, /recorded for feature F-OTHER/);
  p.record({ contractRevision: 1 });
  assert.match(p.gate().payload.reason, /contract is now at 2/);
});

test("a required check that did not pass blocks, even if the record says ok", () => {
  const { record, gate } = project();
  record({ results: [{ check: "bloom.sequence", status: "unverifiable" }] });
  assert.match(
    gate().payload.reason,
    /required check\(s\) not passing: bloom\.sequence \(unverifiable\)/,
  );
});

test("no contract, or only optional checks, owes nothing (the gate is unchanged)", () => {
  assert.equal(project({ checks: null }).gate().block, false);
  assert.equal(project({ checks: [scenarioCheck({ required: false })] }).gate().block, false);
  assert.equal(featureChecksRequirement(makeTempDir("vfc-none-"), FID), null);
  assert.equal(featureChecksRequirement(makeTempDir("vfc-none-"), null), null);
});
