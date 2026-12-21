import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ECONOMY_SCHEMA } from "./economy-validate.mjs";
import {
  applyLtvBasis,
  blendedPaidCpi,
  conquestGate,
  growthVerdictFor,
  ltvAtEvaluationDay,
  runGrowthReview,
} from "./growth-review.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ECONOMY_MODEL, GROWTH_MODEL, GROWTH_OBSERVATIONS, GROWTH_REVIEW } from "./paths.mjs";
import { survivalAt } from "./solvency-report.mjs";

test("blendedPaidCpi is the install-weighted mean of paid channels", () => {
  const cpi = blendedPaidCpi([
    { installShare: 0.5, cpiUsd: { value: 2.6 } },
    { installShare: 0.5, cpiUsd: 2.1 },
  ]);
  assert.equal(cpi, 2.35);
});

test("ltvAtEvaluationDay survival-weights daily spend by segment share, capped at horizon", () => {
  const verdict = {
    assumptions: { horizonDays: 30 },
    perSegment: {
      f2p: { spendTimeline: Array.from({ length: 31 }, (_, d) => d * 0.1) }, // 0..3.0
      whale: { spendTimeline: Array.from({ length: 31 }, (_, d) => d * 1.0) }, // 0..30
    },
  };
  const model = {
    segments: [
      { id: "f2p", share: 0.9 },
      { id: "whale", share: 0.1 },
    ],
  };
  // Blended daily spend 0.9*0.1 + 0.1*1.0 = 0.19, weighted by the (default) churn baseline's survival.
  const surv = (n) => {
    let s = 0;
    for (let d = 1; d <= n; d++) s += survivalAt(undefined, d);
    return s;
  };
  assert.equal(ltvAtEvaluationDay(verdict, model, 7), Math.round(0.19 * surv(7) * 100) / 100);
  // beyond horizon clamps to day 30
  assert.equal(ltvAtEvaluationDay(verdict, model, 99), Math.round(0.19 * surv(30) * 100) / 100);
});

test("applyLtvBasis haircuts only gross", () => {
  assert.equal(applyLtvBasis(10, "gross", 0.7), 7);
  assert.equal(applyLtvBasis(10, "netOfStore", 0.7), 10);
  assert.equal(applyLtvBasis(10, "contributionMargin", 0.7), 10);
});

test("growthVerdictFor maps roas to the fixed vocabulary, boundaries inclusive (finding 8)", () => {
  const t = { scalableRoas: 1.2, marginalRoas: 1.0 };
  assert.equal(growthVerdictFor(1.5, t), "scalable");
  assert.equal(growthVerdictFor(1.2, t), "scalable"); // exact scalable boundary (>=)
  assert.equal(growthVerdictFor(1.19, t), "marginal"); // just below scalable
  assert.equal(growthVerdictFor(1.05, t), "marginal");
  assert.equal(growthVerdictFor(1.0, t), "marginal"); // exact marginal boundary (>=)
  assert.equal(growthVerdictFor(0.99, t), "underwater"); // just below marginal
  assert.equal(growthVerdictFor(0.8, t), "underwater");
});

// --- the measured-cohort conquest gate (Task 8) ---

const NOW = () => Date.parse("2026-08-20T00:00:00Z");

function acqModel(overrides = {}) {
  return {
    acquisition: {
      budget: { scoutUsd: 200 },
      retentionBands: { d1: [0.3, 0.45], d7: [0.1, 0.2], source: "research" },
      killThresholds: { maxCpiUsd: 3.5 },
      conquestGate: { minInstalls: 30, freshnessDays: 30, requireRevenue: true },
      // minDaysBetweenSteps makes the budget step a genuine over-time scale-up (finding 4).
      channels: [
        {
          id: "meta",
          installShare: 1,
          cpiUsd: 2.4,
          scalingPolicy: { budgetStepFactor: 1.5, minDaysBetweenSteps: 5 },
        },
      ],
      ...overrides,
    },
  };
}

// dateRange[0] is the step-ordering anchor; collectedAt drives freshness. Defaults: early + fresh.
function cohort(o) {
  return {
    id: o.id,
    channel: "meta",
    spendUsd: 250,
    installs: 104,
    cpiUsd: 2.4,
    d1: 0.36,
    d7: 0.11,
    revenueUsd: 61,
    revenueIsProxy: false,
    dateRange: ["2026-08-01", "2026-08-07"],
    collectedAt: "2026-08-08",
    ...o,
  };
}

const later = (o) =>
  cohort({ dateRange: ["2026-08-11", "2026-08-17"], collectedAt: "2026-08-17", ...o });

test("no observations → the Phase-1 sentinel (closed, 'no measured cohort')", () => {
  assert.deepEqual(conquestGate(acqModel(), { cohorts: [] }, { now: NOW }), {
    eligible: false,
    blockedBy: ["no measured cohort"],
    qualifyingCohorts: [],
  });
  assert.deepEqual(conquestGate(acqModel(), undefined, { now: NOW }).blockedBy, [
    "no measured cohort",
  ]);
});

test("a single qualifying cohort is NOT enough — needs a budget-step pair", () => {
  const g = conquestGate(acqModel(), { cohorts: [cohort({ id: "c1" })] }, { now: NOW });
  assert.equal(g.eligible, false);
  assert.ok(g.blockedBy.some((b) => /budget step/.test(b)));
});

test("a later, higher-spend cohort >= minDaysBetweenSteps after the earlier one → eligible", () => {
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), later({ id: "c2", spendUsd: 400 })],
  };
  const g = conquestGate(acqModel(), obs, { now: NOW }); // gap 10d >= 5, 400 >= 250x1.5
  assert.equal(g.eligible, true);
  assert.deepEqual(g.qualifyingCohorts.sort(), ["c1", "c2"]);
});

test("two SAME-DAY cohorts do NOT count as a budget step (finding 4)", () => {
  // same dateRange — magnitude alone must not open conquest
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), cohort({ id: "c2", spendUsd: 400 })],
  };
  const g = conquestGate(acqModel(), obs, { now: NOW });
  assert.equal(g.eligible, false);
  assert.ok(g.blockedBy.some((b) => /budget step/.test(b)));
});

test("higher-spend-FIRST is not a scale-up (finding 4)", () => {
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 400 }), later({ id: "c2", spendUsd: 250 })],
  };
  assert.equal(conquestGate(acqModel(), obs, { now: NOW }).eligible, false);
});

test("a future-dated cohort is not fresh (finding 6)", () => {
  const obs = {
    cohorts: [
      cohort({ id: "c1", spendUsd: 250 }),
      later({ id: "c2", spendUsd: 400, collectedAt: "2026-09-01" }),
    ],
  };
  const g = conquestGate(acqModel(), obs, { now: NOW }); // c2 collectedAt AFTER now → negative age
  assert.equal(g.eligible, false);
  assert.deepEqual(g.qualifyingCohorts, ["c1"]);
});

test("a retention-band breach keeps the gate closed", () => {
  const obs = {
    cohorts: [cohort({ id: "c1", d1: 0.1 }), later({ id: "c2", spendUsd: 400, d1: 0.1 })],
  };
  assert.equal(conquestGate(acqModel(), obs, { now: NOW }).eligible, false);
});

test("a stale cohort (outside the freshness window) does not qualify", () => {
  const obs = {
    cohorts: [
      cohort({ id: "c1", collectedAt: "2026-05-01" }),
      later({ id: "c2", spendUsd: 400, collectedAt: "2026-05-10" }),
    ],
  };
  assert.equal(conquestGate(acqModel(), obs, { now: NOW }).eligible, false);
});

test("an UNDECLARED channel cannot open conquest — same-day 1.6x pair on 'ghost' (FIX-3)", () => {
  // Reproduced bypass: a cohort channel matching no acquisition.channels[].id resolved to an empty
  // scalingPolicy, so minDaysBetweenSteps defaulted to 0 and the temporal-gap guard silently
  // vanished — two SAME-DAY cohorts at 1.6x spend opened the gate.
  const obs = {
    cohorts: [
      cohort({ id: "c1", channel: "ghost", spendUsd: 250 }),
      cohort({ id: "c2", channel: "ghost", spendUsd: 400 }), // same dateRange + collectedAt
    ],
  };
  const g = conquestGate(acqModel(), obs, { now: NOW });
  assert.equal(g.eligible, false);
  assert.deepEqual(g.qualifyingCohorts, []); // undeclared cohorts are not measured evidence
  assert.ok(g.blockedBy.some((b) => /ghost/.test(b))); // names WHY, never a silent no
});

test("an undeclared cohort closes the gate even beside a genuine declared step (FIX-3)", () => {
  // Fail-closed: observations referencing a channel outside the acquisition plan mean the
  // model↔measurement join is incomplete, so the gate reports it instead of dropping it silently.
  const obs = {
    cohorts: [
      cohort({ id: "c1", spendUsd: 250 }),
      later({ id: "c2", spendUsd: 400 }),
      cohort({ id: "c3", channel: "ghost", spendUsd: 900 }),
    ],
  };
  const g = conquestGate(acqModel(), obs, { now: NOW });
  assert.equal(g.eligible, false);
  assert.deepEqual(g.qualifyingCohorts, ["c1", "c2"]);
  assert.ok(g.blockedBy.some((b) => /ghost/.test(b)));
});

test("a DECLARED channel still opens conquest exactly as before (FIX-3 no regression)", () => {
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), later({ id: "c2", spendUsd: 400 })],
  };
  assert.deepEqual(conquestGate(acqModel(), obs, { now: NOW }), {
    eligible: true,
    blockedBy: [],
    qualifyingCohorts: ["c1", "c2"],
  });
});

test("a DECLARED channel with NO scalingPolicy cannot open conquest — same-day 1.6x (FIX-4)", () => {
  // FIX-3's sibling, one layer in: the channel IS declared, but it authors no scalingPolicy, so
  // minDaysBetweenSteps defaulted to 0 and the temporal-gap guard silently vanished again.
  const model = acqModel({ channels: [{ id: "meta", installShare: 1, cpiUsd: 2.4 }] });
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), cohort({ id: "c2", spendUsd: 400 })],
  };
  const g = conquestGate(model, obs, { now: NOW });
  assert.equal(g.eligible, false);
  // The cohorts themselves are sound measurement — it is the MODEL that is incomplete.
  assert.deepEqual(g.qualifyingCohorts, ["c1", "c2"]);
  assert.ok(g.blockedBy.some((b) => /"meta"/.test(b) && /minDaysBetweenSteps/.test(b)));
});

test("a policy-less channel fails closed even on a genuine over-time step (FIX-4)", () => {
  // 10 days apart at 1.6x WOULD have passed under the defaulted gap. Without an authored policy
  // there is nothing to judge "a genuine step" against, so the gate withholds the advisory.
  const model = acqModel({ channels: [{ id: "meta", installShare: 1, cpiUsd: 2.4 }] });
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), later({ id: "c2", spendUsd: 400 })],
  };
  const g = conquestGate(model, obs, { now: NOW });
  assert.equal(g.eligible, false);
  assert.ok(g.blockedBy.some((b) => /minDaysBetweenSteps/.test(b)));
});

test("a PARTIAL scalingPolicy (no minDaysBetweenSteps) is the same gap (FIX-4)", () => {
  const model = acqModel({
    channels: [
      { id: "meta", installShare: 1, cpiUsd: 2.4, scalingPolicy: { budgetStepFactor: 2 } },
    ],
  });
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), cohort({ id: "c2", spendUsd: 600 })],
  };
  const g = conquestGate(model, obs, { now: NOW }); // same-day 2.4x — magnitude without sequencing
  assert.equal(g.eligible, false);
  assert.ok(g.blockedBy.some((b) => /minDaysBetweenSteps/.test(b)));
});

test("a fully-specified scalingPolicy still opens conquest (FIX-4 no regression)", () => {
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), later({ id: "c2", spendUsd: 400 })],
  };
  assert.deepEqual(conquestGate(acqModel(), obs, { now: NOW }), {
    eligible: true,
    blockedBy: [],
    qualifyingCohorts: ["c1", "c2"],
  });
});

test("an EXPLICIT minDaysBetweenSteps: 0 is an authored choice, not a gap (FIX-4)", () => {
  // Gate parameters live in the model, not doctrine (§7g). What the gate must never do is INVENT
  // the loosest setting on the author's behalf; honouring one they signed is the whole posture.
  const model = acqModel({
    channels: [
      {
        id: "meta",
        installShare: 1,
        cpiUsd: 2.4,
        scalingPolicy: { budgetStepFactor: 1.5, minDaysBetweenSteps: 0 },
      },
    ],
  });
  const obs = {
    cohorts: [cohort({ id: "c1", spendUsd: 250 }), cohort({ id: "c2", spendUsd: 400 })],
  };
  assert.equal(conquestGate(model, obs, { now: NOW }).eligible, true);
});

// --- the orchestrator: runGrowthReview + the unmeasured degrade (Task 9) ---

function economyModel(withBasis) {
  return {
    version: 2,
    currencies: [{ id: "gems", kind: "hard", start: 0 }],
    faucets: [],
    drains: [],
    progression: { unit: "level", tiers: [{ upTo: 1000, winRate: 0.8, minutesPerAttempt: 3 }] },
    segments: [
      { id: "f2p", share: 0.9, sessionsPerDay: 3, minutesPerSession: 8, iap: null },
      {
        id: "spender",
        share: 0.1,
        sessionsPerDay: 4,
        minutesPerSession: 10,
        iap: { packId: "p1", propensityPerDay: 0.05 },
      },
    ],
    monetization: {
      ...(withBasis ? { ltvBasis: "gross" } : {}),
      iapCatalog: [{ id: "p1", usd: 4.99, grants: [{ currency: "gems", amount: 500 }] }],
    },
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 } },
    horizonDays: 30,
  };
}

// A full, schema-valid growth model — inlined (repo convention: per-file fixtures).
function growthModel() {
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

function setup(withBasis) {
  const root = makeTempDir("growth-review-");
  mkdirSync(dirname(join(root, ECONOMY_MODEL)), { recursive: true });
  mkdirSync(dirname(join(root, GROWTH_MODEL)), { recursive: true });
  writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(economyModel(withBasis)));
  writeFileSync(join(root, GROWTH_MODEL), JSON.stringify(growthModel()));
  return root;
}

test("no growth model → absent (offer semantics, not a failure)", async () => {
  const root = makeTempDir("growth-absent-");
  const r = await runGrowthReview({ root });
  assert.equal(r.status, "absent");
  assert.match(r.messages[0], /growth-model-generation/);
  rmSync(root, { recursive: true, force: true });
});

test("economy model without ltvBasis → unmeasured (DECISION option b), exit-0 verdict", async () => {
  const root = setup(false);
  const r = await runGrowthReview({ root });
  assert.equal(r.verdict, "unmeasured");
  assert.match(r.review.reason, /does not declare its LTV basis/);
  const written = JSON.parse(readFileSync(join(root, GROWTH_REVIEW), "utf8"));
  assert.equal(written.verdict, "unmeasured");
  rmSync(root, { recursive: true, force: true });
});

test("with ltvBasis: produces a numeric ROAS + a real verdict + paid-only CPI", async () => {
  const root = setup(true);
  const r = await runGrowthReview({ root, evaluationDay: 7 });
  assert.ok(["scalable", "marginal", "underwater"].includes(r.verdict));
  assert.equal(r.review.ltvBasis, "gross");
  assert.equal(typeof r.review.roasAtEvaluationDay, "number");
  assert.equal(r.review.blendedPaidCpiUsd, 2.35); // the two-channel model
  assert.equal(r.review.conquest.blockedBy[0], "no measured cohort"); // no observations file
  rmSync(root, { recursive: true, force: true });
});

test("assumption share over budget → unmeasured", async () => {
  const root = setup(true);
  const gm = JSON.parse(readFileSync(join(root, GROWTH_MODEL), "utf8"));
  gm.verdictThresholds.maxAssumptionShare = 0; // any assumption trips it
  writeFileSync(join(root, GROWTH_MODEL), JSON.stringify(gm));
  const r = await runGrowthReview({ root });
  assert.equal(r.verdict, "unmeasured");
  assert.match(r.review.reason, /assumption share/);
  rmSync(root, { recursive: true, force: true });
});

test("telemetry + ledger side channels fire, best-effort", async () => {
  const root = setup(true);
  const events = [];
  const ledger = [];
  const deps = {
    telemetry: (kind, data) => events.push({ kind, ...data }),
    scopeState: {
      loadState: () => ({ stage: "implementation" }),
      setGrowthVerdict: (s, v) => ({ ...s, growthModel: { lastVerdict: v } }),
      saveState: (s) => ledger.push(s),
    },
  };
  await runGrowthReview({ root, deps });
  assert.equal(events[0].kind, "growth");
  assert.ok(
    ["scalable", "marginal", "underwater"].includes(ledger[0].growthModel.lastVerdict.verdict),
  );
  rmSync(root, { recursive: true, force: true });
});

test("a malformed observations file fails the run with exit-1 semantics (finding 1)", async () => {
  const root = setup(true);
  // a cohort missing `installs` — schema-invalid; must NOT be silently fed to the conquest gate.
  writeFileSync(
    join(root, GROWTH_OBSERVATIONS),
    JSON.stringify({
      cohorts: [
        {
          id: "c1",
          channel: "meta",
          spendUsd: 250,
          cpiUsd: 2.4,
          d1: 0.36,
          d7: 0.11,
          collectedAt: "2026-08-09",
        },
      ],
    }),
  );
  const r = await runGrowthReview({ root });
  assert.equal(r.status, "invalid");
  assert.ok(r.messages.some((m) => /observations:/.test(m)));
  rmSync(root, { recursive: true, force: true });
});

test("no paid channels → unmeasured, never underwater (finding 2)", async () => {
  const root = setup(true);
  const gm = growthModel();
  gm.acquisition.channels = [];
  writeFileSync(join(root, GROWTH_MODEL), JSON.stringify(gm));
  const r = await runGrowthReview({ root });
  assert.equal(r.verdict, "unmeasured");
  assert.match(r.review.reason, /no positive paid CPI basis/);
  rmSync(root, { recursive: true, force: true });
});

test("an unknown ltvBasis → unmeasured, never a haircut-skipping pass-through (finding 3)", async () => {
  const root = setup(true);
  const em = JSON.parse(readFileSync(join(root, ECONOMY_MODEL), "utf8"));
  em.monetization.ltvBasis = "net"; // typo — not in the enum
  writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(em));
  const r = await runGrowthReview({ root });
  assert.equal(r.verdict, "unmeasured");
  assert.match(r.review.reason, /unknown LTV basis/);
  rmSync(root, { recursive: true, force: true });
});

test("every ltvBasis the ECONOMY schema accepts is understood by the engine (contract sync)", async () => {
  // The cross-artifact guard: a basis that is schema-VALID in Civi's economy model must never be
  // rejected by Dani's engine as unknown. Reads the enum from the schema itself, so a drift on
  // either side fails here instead of stranding a project at "unmeasured".
  const bases = JSON.parse(readFileSync(ECONOMY_SCHEMA, "utf8")).properties.monetization.properties
    .ltvBasis.enum;
  assert.deepEqual(bases, ["gross", "netOfStore", "contributionMargin"]);
  for (const basis of bases) {
    const root = setup(true);
    const em = JSON.parse(readFileSync(join(root, ECONOMY_MODEL), "utf8"));
    em.monetization.ltvBasis = basis;
    writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(em));
    const r = await runGrowthReview({ root });
    assert.notEqual(r.verdict, "unmeasured", `basis "${basis}" must produce a real verdict`);
    assert.equal(r.review.ltvBasis, basis);
    rmSync(root, { recursive: true, force: true });
  }
});

test("netOfStore is NOT haircut — its ROAS is 1/netRevenueShare of the gross one", async () => {
  const read = async (basis) => {
    const root = setup(true);
    const em = JSON.parse(readFileSync(join(root, ECONOMY_MODEL), "utf8"));
    em.monetization.ltvBasis = basis;
    writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(em));
    const r = await runGrowthReview({ root, evaluationDay: 7 });
    rmSync(root, { recursive: true, force: true });
    return r.review;
  };
  const gross = await read("gross");
  const net = await read("netOfStore");
  // netRevenueShare 0.7 applies ONLY to the gross basis; double-discounting is the bug this prevents.
  assert.equal(gross.ltvAtEvaluationDay, Math.round(net.ltvAtEvaluationDay * 0.7 * 100) / 100);
  assert.ok(net.roasAtEvaluationDay > gross.roasAtEvaluationDay);
});
