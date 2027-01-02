import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assumptionShare,
  claimSaturation,
  claimTokens,
  GROWTH_MODEL_SCHEMA,
  GROWTH_OBS_SCHEMA,
  validateGrowthModel,
  validateGrowthModelFile,
  validateObservations,
} from "./growth-validate.mjs";

const schema = () => JSON.parse(readFileSync(GROWTH_MODEL_SCHEMA, "utf8"));
const obsSchema = () => JSON.parse(readFileSync(GROWTH_OBS_SCHEMA, "utf8"));

function goodModel() {
  return {
    meta: {
      schemaVersion: 1,
      genreId: "casual/puzzle/match-3",
      createdAt: "2026-07-24",
      updatedAt: "2026-07-24",
    },
    positioning: {
      audience: { primary: "a", secondary: "b" },
      hook: "h",
      promise: "p",
      differentiators: [{ claim: "c", evidence: "GDD §2" }],
      competitiveSet: [
        {
          name: "X",
          store: "play",
          storefront: "US",
          locale: "en-US",
          sourceUrl: "https://x",
          accessedAt: "2026-07-20",
        },
      ],
      approvedClaims: ["c"],
      prohibitedClaims: [],
    },
    storeStrategies: { play: {}, apple: {} },
    acquisition: {
      evaluationDay: 7,
      targetRoasAtEvaluationDay: { value: 1.2, source: "assumption" },
      netRevenueShare: { value: 0.7, source: "assumption" },
      organicInstallShare: { value: 0.4, source: "assumption" },
      channels: [
        {
          id: "meta",
          installShare: 0.5,
          cpiUsd: { value: 2.6, source: "research", asOf: "2026-07" },
          scalingPolicy: { budgetStepFactor: 2, minDaysBetweenSteps: 5 },
        },
        {
          id: "uac",
          installShare: 0.5,
          cpiUsd: { value: 2.1, source: "research", asOf: "2026-07" },
          scalingPolicy: { budgetStepFactor: 1.5, minDaysBetweenSteps: 3 },
        },
      ],
      budget: { scoutUsd: 500, scoutDailyCapUsd: 50, conquestDailyUsd: 1000 },
      killThresholds: { maxCpiUsd: 3.5, minD1: 0.32, minD7: 0.1, minRoasAtEvaluationDay: 0.5 },
      retentionBands: { d1: [0.3, 0.45], d7: [0.1, 0.2], source: "research", asOf: "2026-07" },
    },
    verdictThresholds: { scalableRoas: 1.2, marginalRoas: 1.0, maxAssumptionShare: 0.6 },
  };
}

test("a well-formed model validates green", () => {
  assert.equal(validateGrowthModel(goodModel(), schema()).ok, true);
});

test("installShare must sum to 1 across paid channels", () => {
  const m = goodModel();
  m.acquisition.channels[0].installShare = 0.7;
  const r = validateGrowthModel(m, schema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /installShare/.test(e)));
});

test("a differentiator without evidence fails", () => {
  const m = goodModel();
  delete m.positioning.differentiators[0].evidence;
  assert.equal(validateGrowthModel(m, schema()).ok, false);
});

test("marginalRoas must be <= scalableRoas", () => {
  const m = goodModel();
  m.verdictThresholds.marginalRoas = 1.5;
  assert.equal(validateGrowthModel(m, schema()).ok, false);
});

test("a competitiveSet entry missing sourceUrl/accessedAt fails", () => {
  const m = goodModel();
  delete m.positioning.competitiveSet[0].sourceUrl;
  assert.equal(validateGrowthModel(m, schema()).ok, false);
  // accessedAt alone is just as load-bearing: evidence is date-scoped, so dropping only the
  // access date must fail on its own (each scoping field is independently required).
  const m2 = goodModel();
  delete m2.positioning.competitiveSet[0].accessedAt;
  const r2 = validateGrowthModel(m2, schema());
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => /missing accessedAt/.test(e)));
});

test("a schemaVersion mismatch is a hard error (re-author, never guess)", () => {
  const m = goodModel();
  m.meta.schemaVersion = 2;
  const r = validateGrowthModel(m, schema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /schemaVersion mismatch/.test(e)));
});

test("assumptionShare counts the researched benchmark set incl. retentionBands (finding 7)", () => {
  // goodModel: targetRoas/netRevenueShare/organicInstallShare = assumption (3);
  // retentionBands source=research + 2 channel cpiUsd source=research (not assumed). 3/6 = 0.5.
  assert.equal(assumptionShare(goodModel()), 0.5);
  // Unlabel retentionBands (drop its source) → it now counts as assumption: 4/6.
  const m = goodModel();
  delete m.acquisition.retentionBands.source;
  assert.equal(assumptionShare(m), 4 / 6);
});

test("a channel with a non-positive cpiUsd is rejected (finding 2)", () => {
  const m = goodModel();
  m.acquisition.channels[0].cpiUsd = { value: 0, source: "research" };
  const r = validateGrowthModel(m, schema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /cpiUsd must be > 0/.test(e)));
});

test("observations validate; a cohort missing installs fails", () => {
  const good = {
    cohorts: [
      {
        id: "c1",
        channel: "meta",
        storefront: "US",
        platform: "android",
        dateRange: ["2026-08-01", "2026-08-07"],
        spendUsd: 250,
        installs: 104,
        cpiUsd: 2.4,
        d1: 0.36,
        d7: 0.11,
        revenueUsd: 61,
        revenueIsProxy: false,
        source: "direct",
        collectedAt: "2026-08-09",
      },
    ],
  };
  assert.equal(validateObservations(good, obsSchema()).ok, true);
  const bad = structuredClone(good);
  delete bad.cohorts[0].installs;
  assert.equal(validateObservations(bad, obsSchema()).ok, false);
});

test("two cohorts sharing an id are rejected (the conquest report keys on id)", () => {
  const cohort = (id) => ({
    id,
    channel: "meta",
    storefront: "US",
    platform: "android",
    dateRange: ["2026-08-01", "2026-08-07"],
    spendUsd: 250,
    installs: 104,
    cpiUsd: 2.4,
    d1: 0.36,
    d7: 0.11,
    source: "direct",
    collectedAt: "2026-08-09",
  });
  const r = validateObservations({ cohorts: [cohort("c1"), cohort("c1")] }, obsSchema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /duplicate cohort id/.test(e)));
});

test("an absent model is a STATE, not a validation error (ok:true, errors empty, note set)", () => {
  const r = validateGrowthModelFile({
    modelPath: join(tmpdir(), "growth-model-does-not-exist-9d3f1c.json"),
  });
  assert.equal(r.absent, true);
  // The bug: a caller reading .ok or .errors first saw a validation FAILURE for a
  // not-applicable state. Absent must not look like invalid.
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.ok(r.notes.some((n) => /no growth model/.test(n)));
  assert.ok(r.notes.some((n) => /not a failure/.test(n)));
});

// ── I001: a differentiator the whole category also claims is not a differentiator ──

const competitor = (name, note) => ({
  name,
  note,
  store: "play",
  storefront: "US",
  locale: "en-US",
  sourceUrl: `https://x/${name}`,
  accessedAt: "2026-07-20",
});

test("claimTokens drops filler and short words, keeps the load-bearing ones", () => {
  assert.deepEqual([...claimTokens("No timers, ever")], ["timers", "ever"]);
  assert.deepEqual([...claimTokens("the game for you")], []);
});

test("claimSaturation counts the competitors whose own text already makes the claim", () => {
  const set = [
    competitor("A", "relaxing, no timers"),
    competitor("B", "no timers and no lives"),
    competitor("C", "timed levels with combos"),
  ];
  const s = claimSaturation("no timers", set);
  assert.deepEqual(s.matched, ["A", "B"]);
  assert.equal(s.total, 3);
  // A claim with no significant tokens can never be "saturated" by accident.
  assert.deepEqual(claimSaturation("the and for", set).matched, []);
});

test("a saturated hook warns — the exact 'no timers' failure, caught at validate time", () => {
  const m = goodModel();
  m.positioning.hook = "No timers";
  m.positioning.competitiveSet = [
    competitor("A", "no timers"),
    competitor("B", "no timers here"),
    competitor("C", "absolutely no timers"),
  ];
  const r = validateGrowthModel(m, schema());
  const w = r.warnings.filter((x) => /not a differentiator/.test(x));
  assert.equal(w.length, 1);
  assert.match(w[0], /positioning\.hook/);
  assert.match(w[0], /3 of 3/);
  assert.equal(r.ok, true, "advisory: saturation warns, it never fails the model");
});

test("a saturated differentiator claim warns; an unclaimed one does not", () => {
  const m = goodModel();
  m.positioning.differentiators = [
    { claim: "no timers", evidence: "GDD §2" },
    { claim: "hand-painted seasonal boards", evidence: "GDD §5" },
  ];
  m.positioning.competitiveSet = [
    competitor("A", "no timers"),
    competitor("B", "no timers"),
    competitor("C", "no timers"),
    competitor("D", "timed play"),
  ];
  const w = validateGrowthModel(m, schema()).warnings.filter((x) => /not a differentiator/.test(x));
  assert.equal(w.length, 1);
  assert.match(w[0], /differentiators\[0\]/);
});

test("below the threshold (one competitor, or under half the set) nothing warns", () => {
  const m = goodModel();
  m.positioning.hook = "no timers";
  m.positioning.competitiveSet = [
    competitor("A", "no timers"),
    competitor("B", "timed"),
    competitor("C", "timed"),
  ];
  assert.deepEqual(
    validateGrowthModel(m, schema()).warnings.filter((x) => /not a differentiator/.test(x)),
    [],
  );
  // …and an empty competitive set can never manufacture a warning.
  m.positioning.competitiveSet = [];
  assert.deepEqual(
    validateGrowthModel(m, schema()).warnings.filter((x) => /not a differentiator/.test(x)),
    [],
  );
});
