import assert from "node:assert/strict";
import { test } from "node:test";
import { assertionFor, emitGut, gdValue, groupByScenario, SCENARIOS } from "./trace-golden.mjs";

function trace(over = {}) {
  return {
    title: "T",
    mechanic: "match-and-clear",
    screen: "board",
    frozenAt: "2026-08-01T00:00:00.000Z",
    source: { sha256: "a".repeat(64) },
    limits: { capturePrecisionExceedsTolerance: true, note: "24 fps caps precision at 41.4 ms" },
    tolerances: { durationS: 0.04 },
    claims: [
      { id: "RULE-001", loadBearing: true },
      { id: "RULE-002", loadBearing: true },
      { id: "LOCK-001", loadBearing: true },
      { id: "FEEL-001", loadBearing: false },
    ],
    actions: [
      {
        id: "ACT-001",
        expect: [
          {
            claimId: "RULE-001",
            kind: "state-transition",
            from: "idle",
            to: "resolving",
            byS: 0.05,
          },
          { claimId: "RULE-002", kind: "outcome", field: "score.delta", value: 250 },
          { claimId: "LOCK-001", kind: "input-lockout", forS: 0.455, bound: "upper" },
          {
            claimId: "FEEL-001",
            kind: "duration",
            field: "anim.pop",
            valueS: 0.28,
            toleranceS: 0.04,
          },
        ],
      },
    ],
    untestable: [],
    ...over,
  };
}

test("gdValue emits GDScript literals, escaping strings", () => {
  assert.equal(gdValue(7), "7");
  assert.equal(gdValue(true), "true");
  assert.equal(gdValue(null), "null");
  assert.equal(gdValue([1, 2]), "[1, 2]");
  assert.equal(gdValue({ base: 100, increment: 25 }), '{"base": 100, "increment": 25}');
  assert.equal(gdValue('he said "hi"'), '"he said \\"hi\\""');
});

test("every assertion carries its claim id into the failure message", () => {
  for (const e of trace().actions[0].expect) {
    const line = assertionFor(e, { durationS: 0.04 });
    assert.ok(line.includes(e.claimId), `${e.kind} assertion must name ${e.claimId}`);
  }
});

test("input-lockout asserts a <= bound, never equality", () => {
  const line = assertionFor({ claimId: "LOCK-001", kind: "input-lockout", forS: 0.455 });
  assert.ok(line.includes("assert_lte"));
  assert.ok(line.includes("UPPER BOUND"));
});

// THE DURATION POLICY (trace-durations.mjs): tolerance = max(0.5 s perceptual
// floor, 0.15 * claim), gating cutoff 1.5 s. These three tests replace one that
// asserted the trace's OWN per-claim tolerance was carried into the assertion —
// which is exactly the behaviour the 2026-08-04 director correction retired.
test("a duration claim under the gating cutoff is MEASURED, never passed or failed", () => {
  const line = assertionFor({
    claimId: "FEEL-001",
    kind: "duration",
    field: "anim.pop",
    valueS: 0.28,
  });
  assert.ok(line.includes("_record_duration"), "a sub-cutoff duration must be recorded");
  assert.ok(
    !line.includes("assert_almost_eq"),
    "a 0.5 s window on a 0.28 s claim admits a build that skips the animation — it must not gate",
  );
  assert.ok(line.includes("FEEL-001"));
});

test("a duration claim at or above the cutoff is gated on the policy's tolerance", () => {
  const line = assertionFor({
    claimId: "FEEL-009",
    kind: "duration",
    field: "anim.long",
    valueS: 4,
  });
  assert.ok(line.includes("assert_almost_eq"));
  // max(0.5, 0.15 * 4) = 0.6 — the relative term dominates above d = 3.33 s.
  assert.ok(line.includes("0.6"), "the window must come from durationTolerance()");
  assert.ok(line.includes("600 ms"));
  assert.ok(line.includes("FEEL-009"));
});

test("a declared per-claim tolerance is ignored — the policy owns the window", () => {
  const line = assertionFor(
    { claimId: "FEEL-009", kind: "duration", field: "anim.long", valueS: 4, toleranceS: 0.0414 },
    { durationS: 0.04 },
  );
  assert.ok(!line.includes("0.0414"), "a declared narrowing was always ignored");
  assert.ok(line.includes("0.6"));
});

test("an unmeasured duration is the one thing that still fails below the cutoff", () => {
  const gd = emitGut(trace());
  assert.ok(gd.includes("was NOT MEASURED"));
  assert.ok(
    gd.includes("counts against coverage and never as a pass"),
    "missing coverage must never read as a pass",
  );
});

test("scoring expectations route to the scoring scenario", () => {
  const g = groupByScenario(trace());
  assert.equal(g.get("scoring").length, 1);
  assert.equal(g.get("scoring")[0].claimId, "RULE-002");
  assert.equal(g.get("input_lockout").length, 1);
});

test("an unknown or untestable claim contributes NO assertion", () => {
  const t = trace({ untestable: [{ claimId: "RULE-002", reason: "not readable from footage" }] });
  const g = groupByScenario(t);
  assert.equal(g.get("scoring").length, 0);
  const t2 = trace();
  t2.claims[1] = { id: "RULE-002", unknown: true, loadBearing: true };
  assert.equal(groupByScenario(t2).get("scoring").length, 0);
});

test("a scenario with no backing claim is PENDING with the reason — never silently omitted", () => {
  const gd = emitGut(trace({ actions: [] }));
  for (const s of SCENARIOS) {
    assert.ok(gd.includes(`func test_${s.id}()`), `${s.id} must exist even with no claim`);
  }
  assert.ok(gd.includes("it is unwritten"));
  assert.ok(
    !gd.includes("assert_eq("),
    "no assertions may be invented where the trace has no claim",
  );
});

test("emitGut stamps provenance and the capture limit into the generated file", () => {
  const gd = emitGut(trace());
  assert.ok(gd.startsWith("# GENERATED from reference-trace.json"));
  assert.ok(gd.includes("2026-08-01T00:00:00.000Z"));
  assert.ok(gd.includes("a".repeat(64)));
  assert.ok(gd.includes("CAPTURE LIMIT"));
  assert.ok(gd.includes("extends GutTest"));
  assert.ok(gd.includes("_driver.seed_rng("), "the replay must be seeded");
});

test("a declared-untestable claim becomes a pending scenario carrying its reason", () => {
  const gd = emitGut(
    trace({ untestable: [{ claimId: "RULE-004", reason: "score law beyond n=13 unknown" }] }),
  );
  assert.ok(gd.includes("func test_untestable_rule_004()"));
  assert.ok(gd.includes("score law beyond n=13 unknown"));
});

test("every scenario asserts the build exposed something before asserting anything else", () => {
  const gd = emitGut(trace());
  assert.ok(gd.includes("counts against coverage and never as a pass"));
});
