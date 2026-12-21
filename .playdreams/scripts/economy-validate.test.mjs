import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  benchmarkEntries,
  ECONOMY_SCHEMA,
  scanStrings,
  validateEconomyModel,
  validateEconomyModelFile,
} from "./economy-validate.mjs";

const loadSchema = () => JSON.parse(readFileSync(ECONOMY_SCHEMA, "utf8"));

// A full, valid economy model (the plan §4 example shape) — built FRESH per test so a mutation in
// one case can never leak into another.
export function makeModel() {
  return {
    version: 2,
    currencies: [
      { id: "coins", kind: "soft", start: 200 },
      { id: "gems", kind: "hard", start: 20 },
    ],
    faucets: [
      { id: "win-reward", currency: "coins", amount: 50, per: "level_complete" },
      { id: "daily-bonus", currency: "coins", amount: 100, per: "day" },
      {
        id: "rewarded-ad",
        currency: "coins",
        amount: 30,
        per: "session_start",
        capPerDay: 3,
        rewardedAd: true,
        adoption: {
          f2p: { value: 0.6, source: "genre-guide" },
          minnow: 0.4,
          dolphin: 0.2,
          whale: 0.1,
        },
      },
    ],
    drains: [
      {
        id: "booster",
        currency: "coins",
        amount: 80,
        per: "level_attempt",
        probability: 0.35,
        optional: true,
      },
      {
        id: "retry",
        currency: "gems",
        amount: 10,
        per: "level_fail",
        probability: 0.5,
        optional: true,
      },
      { id: "gate", currency: "coins", amount: 600, per: "tier_advance", optional: false },
    ],
    progression: {
      unit: "level",
      tiers: [
        { upTo: 10, winRate: { value: 0.9, source: "assumption" }, minutesPerAttempt: 3 },
        { upTo: 30, winRate: 0.7, minutesPerAttempt: 4 },
      ],
    },
    segments: [
      { id: "f2p", share: 0.95, sessionsPerDay: 3, minutesPerSession: 8, iap: null },
      {
        id: "minnow",
        share: 0.03,
        sessionsPerDay: 4,
        minutesPerSession: 10,
        iap: { packId: "starter", propensityPerDay: 0.02 },
      },
      {
        id: "dolphin",
        share: 0.015,
        sessionsPerDay: 5,
        minutesPerSession: 15,
        iap: { packId: "value", propensityPerDay: 0.06 },
      },
      {
        id: "whale",
        share: 0.005,
        sessionsPerDay: 6,
        minutesPerSession: 20,
        iap: { packId: "mega", propensityPerDay: 0.15 },
      },
    ],
    monetization: {
      iapCatalog: [
        { id: "starter", usd: 2.99, grants: [{ currency: "gems", amount: 300 }] },
        { id: "value", usd: 9.99, grants: [{ currency: "gems", amount: 1200 }] },
        { id: "mega", usd: 49.99, grants: [{ currency: "gems", amount: 7500 }] },
      ],
      ads: { interstitialPerSession: 1, ecpmUsd: 10, rewardedEcpmUsd: 18 },
    },
    churn: { baseline: { d1: 0.45, d7: 0.2, d30: 0.08 }, grindWallMinutes: 240 },
    thresholds: { starvedDays: 2, inflationMultiple: 20 },
    sensitivity: { sessionsPerDay: 0.2, winRate: 0.15, propensityPerDay: 0.3 },
    horizonDays: 30,
  };
}

test("a full valid model passes with zero errors (warnings allowed)", () => {
  const r = validateEconomyModel(makeModel(), loadSchema());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("bare numbers on benchmark-class fields warn as unlabeled; labeled ones do not", () => {
  const r = validateEconomyModel(makeModel(), loadSchema());
  assert.ok(
    r.warnings.some((w) => w.includes("segments.f2p.sessionsPerDay") && w.includes("unlabeled")),
  );
  assert.ok(r.warnings.some((w) => w.includes("progression.tiers[1].winRate")));
  // Labeled fields are never flagged.
  assert.ok(!r.warnings.some((w) => w.includes("progression.tiers[0].winRate")));
  assert.ok(!r.warnings.some((w) => w.includes("faucets.rewarded-ad.adoption.f2p")));
});

test("duplicate id in any table is a hard error naming the table and id", () => {
  const m = makeModel();
  m.faucets.push({ id: "win-reward", currency: "coins", amount: 5, per: "day" });
  const r = validateEconomyModel(m, loadSchema());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('duplicate id "win-reward" in faucets')));
});

test("schemaVersion mismatch is a hard error with the regenerate hint", () => {
  const m = makeModel();
  m.version = 99;
  const r = validateEconomyModel(m, loadSchema());
  assert.ok(r.errors.some((e) => /schemaVersion mismatch.*economy-review\.mjs --export/.test(e)));
});

test("comma-decimal string values are a hard error with the exact fix wording", () => {
  const m = makeModel();
  m.faucets[0].amount = "0,35";
  const r = validateEconomyModel(m, loadSchema());
  assert.ok(r.errors.some((e) => e.includes("comma-decimal") && e.includes("dot-decimal")));
});

test("date-like string values are a hard error; free-text note fields are exempt", () => {
  const m = makeModel();
  m.progression.tiers[0].winRate = "2026-07-11";
  m.faucets[0].amount = { value: 50, source: "genre-guide", note: "guide updated 2026-07-01" };
  const r = validateEconomyModel(m, loadSchema());
  assert.ok(r.errors.some((e) => e.includes("looks like a date")));
  assert.ok(!r.errors.some((e) => e.includes("note")));
  assert.deepEqual(scanStrings({ note: "01/02/2026" }), []);
});

test("cross-references: unknown currency and unresolved packId are hard errors", () => {
  const m = makeModel();
  m.drains[0].currency = "gold";
  m.segments[1].iap.packId = "nope";
  const r = validateEconomyModel(m, loadSchema());
  assert.ok(r.errors.some((e) => e.includes('drains.booster: unknown currency "gold"')));
  assert.ok(r.errors.some((e) => e.includes('iap.packId "nope" not in monetization.iapCatalog')));
});

test("a provenance source outside the enum is a schema error", () => {
  const m = makeModel();
  m.progression.tiers[0].winRate = { value: 0.9, source: "vibes" };
  const r = validateEconomyModel(m, loadSchema());
  assert.equal(r.ok, false);
});

test("benchmarkEntries walks every benchmark-class location", () => {
  const paths = benchmarkEntries(makeModel()).map((e) => e.path);
  for (const p of [
    "segments.f2p.share",
    "segments.whale.iap.propensityPerDay",
    "progression.tiers[0].winRate",
    "faucets.rewarded-ad.adoption.dolphin",
    "monetization.ads.ecpmUsd",
    "churn.baseline.d30",
  ])
    assert.ok(paths.includes(p), `missing ${p}`);
});

test("monetization.ltvBasis: every valid basis validates green", () => {
  // The growth layer's LTV join reads this field; the enum MUST match growth-review's VALID_BASES.
  for (const basis of ["gross", "netOfStore", "contributionMargin"]) {
    const m = makeModel();
    m.monetization.ltvBasis = basis;
    const r = validateEconomyModel(m, loadSchema());
    assert.deepEqual(r.errors, [], `ltvBasis "${basis}" should validate`);
  }
});

test("monetization.ltvBasis outside the enum is a schema error", () => {
  const m = makeModel();
  m.monetization.ltvBasis = "net"; // the typo that would silently skip the gross haircut
  assert.equal(validateEconomyModel(m, loadSchema()).ok, false);
});

test("monetization.ltvBasis is OPTIONAL — a model omitting it still validates", () => {
  const m = makeModel();
  assert.equal(m.monetization.ltvBasis, undefined);
  assert.equal(validateEconomyModel(m, loadSchema()).ok, true);
});

test("validateEconomyModelFile: an absent model reports absent:true", () => {
  const r = validateEconomyModelFile({ modelPath: "no/such/economy-model.json" });
  assert.equal(r.ok, false);
  assert.equal(r.absent, true);
});
