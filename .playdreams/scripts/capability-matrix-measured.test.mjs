// Insights A22: a dimension read `observed` (verification "measured-from-footage") on a coverage
// claim alone — jump-and-climb's termination-rules: the post-run screen is in the footage, but what
// kills the character was never measured — so the matrix's counts over-read. `observed` now splits:
// with a linked reference-measurements record id (M-###) it is measured-from-footage; without one
// it is covered-in-footage, counted apart, carried, and the matrix may not claim completeness.
// Blocking is unchanged, so an intake already validated against a matrix is not retro-blocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applicableDimensions, buildMatrix, evaluateMatrix } from "./capability-matrix.mjs";

const ALL = applicableDimensions({}).map((d) => d.id);
const measuredAll = () =>
  Object.fromEntries(
    ALL.map((id) => [id, { state: "observed", evidence: "span 0:12-0:40", measurement: "M-001" }]),
  );

test("observed with a measurement id is measured; without one it is coverage only", () => {
  const m = buildMatrix({
    "core-loop-rules": { state: "observed", evidence: "span 1", measurement: "M-004" },
    "termination-rules": { state: "observed", evidence: "post-run screen visible" },
    "input-mapping": { state: "observed", evidence: "tap timing per M-012 and M-013" },
  });
  const by = Object.fromEntries(m.dimensions.map((d) => [d.id, d]));
  assert.equal(by["core-loop-rules"].verification, "measured-from-footage");
  assert.deepEqual(by["core-loop-rules"].measurements, ["M-004"]);
  assert.equal(by["termination-rules"].verification, "covered-in-footage");
  assert.deepEqual(by["termination-rules"].measurements, []);
  assert.deepEqual(by["input-mapping"].measurements, ["M-012", "M-013"]);
});

test("a malformed measurement id links nothing", () => {
  const m = buildMatrix({
    "core-loop-rules": { state: "observed", evidence: "x", measurement: "M12" },
  });
  assert.equal(
    m.dimensions.find((d) => d.id === "core-loop-rules").verification,
    "covered-in-footage",
  );
});

test("evaluateMatrix: coverage-only observed is carried and forbids a completeness claim", () => {
  const full = evaluateMatrix(buildMatrix(measuredAll()));
  assert.equal(full.completeness, "complete");
  assert.equal(full.mayClaimComplete, true);
  assert.equal(full.counts.observedUnmeasured, 0);

  const obs = measuredAll();
  delete obs["termination-rules"].measurement;
  const v = evaluateMatrix(buildMatrix(obs));
  assert.equal(v.ok, true, "not retro-blocking");
  assert.equal(v.completeness, "incomplete");
  assert.equal(v.mayClaimComplete, false);
  assert.equal(v.counts.observedUnmeasured, 1);
  assert.match(v.carried.join("\n"), /termination-rules: observed \(coverage only\)/);
});

test("a matrix written before the split is judged by its evidence text", () => {
  const legacy = buildMatrix(measuredAll());
  for (const d of legacy.dimensions) {
    delete d.measurements;
    d.verification = "measured-from-footage";
  }
  legacy.dimensions[0].evidence = "frame f_0040, M-007";
  const v = evaluateMatrix(legacy);
  assert.equal(v.counts.observedUnmeasured, legacy.dimensions.length - 1);
  assert.equal(v.mayClaimComplete, false);
});
