import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  checkRefProvenance,
  normalizeUrl,
  TRACE_SCHEMA,
  validateTrace,
  validateTraceSemantics,
} from "./trace-validate.mjs";

const SCHEMA = JSON.parse(readFileSync(TRACE_SCHEMA, "utf8"));

const REF = [{ sourceUrl: "https://example.test/a", at: "00:01", accessedAt: "2026-08-01" }];

function trace(over = {}) {
  return {
    schemaVersion: 1,
    title: "T",
    spanId: "span-01",
    source: { path: "v.mp4", sha256: "a".repeat(64), durationS: 10, cfrFps: 24 },
    limits: { frameIntervalS: 0.0417, durationWorstCaseS: 0.0417 },
    tolerances: {
      durationS: 0.04,
      scoreExact: true,
      transitionOrder: "strict",
      lockoutBound: "upper",
    },
    claims: [
      {
        id: "RULE-001",
        field: "match.tiles",
        value: 2,
        tier: "observed",
        confidence: "high",
        loadBearing: true,
        refs: REF,
      },
    ],
    actions: [
      {
        id: "ACT-001",
        atS: 1,
        input: { kind: "tap" },
        expect: [{ claimId: "RULE-001", kind: "outcome", field: "match.tiles", value: 2 }],
        evidence: { frames: [1, 2], labelledBy: "human", confidence: "high" },
      },
    ],
    ...over,
  };
}

test("a valid trace passes shape + semantics", () => {
  const r = validateTrace(trace(), SCHEMA, { toolLog: ["https://example.test/a"] });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("a claim with an empty refs[] is REJECTED", () => {
  const t = trace();
  t.claims[0].refs = [];
  const r = validateTraceSemantics(t);
  assert.ok(r.errors.some((e) => /empty refs/.test(e)));
});

test("a claim citing a URL absent from the tool-result log is REJECTED", () => {
  const { errors } = checkRefProvenance(trace(), ["https://example.test/other"]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /never returned/);
  // ...and matching, ignoring query/fragment/trailing slash, passes.
  assert.deepEqual(checkRefProvenance(trace(), ["https://Example.test/a/?x=1#f"]).errors, []);
});

test("provenance is never SILENTLY skipped — a null log warns", () => {
  const { errors, warnings } = checkRefProvenance(trace(), null);
  assert.deepEqual(errors, []);
  assert.match(warnings[0], /NOT checked/);
});

test("normalizeUrl drops query, fragment, trailing slash and case", () => {
  assert.equal(normalizeUrl("HTTPS://A.test/B/?q=1#z"), "https://a.test/b");
  assert.equal(normalizeUrl(""), "");
});

test("unknown:true needs a reason, and may not also carry a value", () => {
  const bare = trace();
  bare.claims[0] = { ...bare.claims[0], unknown: true, value: undefined };
  assert.ok(validateTraceSemantics(bare).errors.some((e) => /no reason/.test(e)));
  const both = trace();
  both.claims[0] = { ...both.claims[0], unknown: true, reason: "r" };
  assert.ok(validateTraceSemantics(both).errors.some((e) => /both a value and unknown/.test(e)));
});

test("a claim that neither asserts nor abstains is rejected", () => {
  const t = trace();
  delete t.claims[0].value;
  assert.ok(validateTraceSemantics(t).errors.some((e) => /must assert or abstain/.test(e)));
});

test("an expectation pointing at an undefined claim is rejected", () => {
  const t = trace();
  t.actions[0].expect[0].claimId = "RULE-999";
  assert.ok(
    validateTraceSemantics(t).errors.some((e) => /which the trace does not define/.test(e)),
  );
});

test("a still-candidate action is rejected — every action is human-confirmed", () => {
  const t = trace();
  t.actions[0].evidence.labelledBy = "candidate";
  assert.ok(validateTraceSemantics(t).errors.some((e) => /still a candidate/.test(e)));
});

test("an ambiguous action with no resolving note is rejected", () => {
  const t = trace();
  t.actions[0].evidence.confidence = "ambiguous";
  assert.ok(validateTraceSemantics(t).errors.some((e) => /never a pick/.test(e)));
});

test("input-lockout must be declared as an upper bound", () => {
  const t = trace();
  t.claims.push({
    id: "LOCK-001",
    field: "lock",
    value: 0.4,
    tier: "observed",
    confidence: "medium",
    loadBearing: true,
    refs: REF,
  });
  t.actions[0].expect.push({
    claimId: "LOCK-001",
    kind: "input-lockout",
    forS: 0.4,
    bound: "exact",
  });
  assert.ok(validateTraceSemantics(t).errors.some((e) => /upper bound/.test(e)));
});

test("a riskClass of uncertain BLOCKS", () => {
  const t = trace();
  t.claims[0].riskClass = "uncertain";
  assert.ok(validateTraceSemantics(t).blocking.some((b) => /uncertain/.test(b)));
});

test("an untestable LOAD-BEARING claim blocks; a non-load-bearing one is carried", () => {
  const t = trace();
  t.untestable = [{ claimId: "RULE-001", reason: "the build exposes no tile count" }];
  assert.equal(validateTraceSemantics(t).blocking.length, 1);
  t.claims[0].loadBearing = false;
  const r = validateTraceSemantics(t);
  assert.equal(r.blocking.length, 0);
  assert.ok(r.warnings.some((w) => /carried, not load-bearing/.test(w)));
});

// ── duration claims must be bound to the region they were measured from ──────

const FPS_24 = 145 / 6;

function durationTrace(claimOver = {}, expectOver = {}) {
  const t = trace();
  t.claims.push({
    id: "FEEL-003",
    field: "anim.tileToTray",
    statement: "Tile arrival transient in the tray (flight settle + landing pop)",
    value: { debiasedS: 0.269 },
    tier: "observed",
    confidence: "medium",
    loadBearing: true,
    refs: REF,
    measuredRegion: { label: "board and tray", x: 0, y: 200, w: 576, h: 1000 },
    edges: { start: "luminance-rise", end: "settle-to-static" },
    captureFps: FPS_24,
    ...claimOver,
  });
  t.actions[0].expect.push({
    claimId: "FEEL-003",
    kind: "duration",
    field: "anim.tileToTray",
    valueS: 0.269,
    ...expectOver,
  });
  return t;
}

test("a region-bound duration claim validates in shape AND semantics", () => {
  const r = validateTrace(durationTrace(), SCHEMA, { toolLog: ["https://example.test/a"] });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("a duration claim with NO measured region is REJECTED", () => {
  const t = durationTrace();
  delete t.claims[1].measuredRegion;
  assert.ok(validateTraceSemantics(t).errors.some((e) => /declares no measured region/.test(e)));
});

test("a duration claim with no declared event edges is REJECTED", () => {
  const t = durationTrace();
  delete t.claims[1].edges;
  assert.ok(validateTraceSemantics(t).errors.some((e) => /no event edges/.test(e)));
});

test("a duration claim that records no capture rate is REJECTED", () => {
  const t = durationTrace();
  delete t.claims[1].captureFps;
  assert.ok(validateTraceSemantics(t).errors.some((e) => /no captureFps/.test(e)));
});

test("REGRESSION: a tile->tray claim measured inside the tray BLOCKS", () => {
  // The I2 calibration's 2x error, reproduced. Not an error (nothing is missing)
  // — it BLOCKS, because only a human can say whether the region or the claim's
  // name is the wrong one.
  const t = durationTrace({ measuredRegion: { label: "tray", x: 60, y: 1040, w: 456, h: 150 } });
  const r = validateTraceSemantics(t);
  assert.deepEqual(r.errors, []);
  assert.equal(r.blocking.length, 1);
  assert.match(r.blocking[0], /FEEL-003/);
  assert.match(r.blocking[0], /DESTINATION/);
});

test("a shape violation short-circuits before semantics", () => {
  const bad = trace({ claims: [] }); // schema requires minItems 1
  const r = validateTrace(bad, SCHEMA, { toolLog: [] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.length > 0);
});

test("the real frozen trace shape validates against the shipped schema", () => {
  // Guards the schema against the exact document I2 produced: a regression here
  // means the schema and the generator have drifted apart.
  const t = trace({
    claims: [
      {
        id: "RULE-004",
        field: "x",
        unknown: true,
        reason: "not readable",
        tier: "unknown",
        confidence: "ambiguous",
        loadBearing: true,
        refs: REF,
      },
      ...trace().claims,
    ],
    untestable: [{ claimId: "RULE-004", reason: "unknown from footage" }],
  });
  const r = validateTrace(t, SCHEMA, { toolLog: ["https://example.test/a"] });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, false, "a load-bearing untestable claim must still block");
  assert.ok(r.blocking.some((b) => /RULE-004/.test(b)));
});
