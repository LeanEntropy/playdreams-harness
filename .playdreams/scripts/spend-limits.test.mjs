// spendCaps: the limits come from the project config (else the defaults); an env value may only
// tighten one, never loosen it; a config null turns a limit off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setLimits } from "./lib/art-gen-job-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { modelCapOf } from "./model-budget.mjs";
import { approvalNeeded, DEFAULT_LIMITS, spendCaps } from "./spend-limits.mjs";

const LOOSEN = {
  JEN_APPROVAL_ABOVE_USD: "1000",
  JEN_MONTHLY_BUDGET_USD: "1000",
  SPRITE_STUDIO_MAX_USD_PER_RUN: "1000",
  SPRITE_STUDIO_MAX_USD_PER_DAY: "1000",
  JEN_MODEL_MONTHLY_BUDGET_USD: "1000",
};

const MODEL_DEFAULTS = { perModelMonthUsd: { defaultUsd: 3, byModel: {} } };

test("no config file, or no budget key in it: BUDGET_NOT_SET, which every paid path refuses on", () => {
  const root = makeTempDir("limits-");
  for (const env of [{}, LOOSEN]) {
    const caps = spendCaps(root, env);
    assert.equal(caps.configCode, "BUDGET_NOT_SET");
    assert.match(caps.configError, /Settings page/);
    assert.equal(approvalNeeded(caps, 0.01), "config");
  }
  setLimits(root, {});
  assert.equal(
    spendCaps(root, {}).configCode,
    "BUDGET_NOT_SET",
    "an empty costLedger is no budget",
  );
  assert.equal(spendCaps(null, {}).configError, undefined, "no repo root is the bare defaults");
});

test("one budget key set: the defaults fill the rest; an env that loosens them has no effect", () => {
  const root = makeTempDir("limits-");
  setLimits(root, { perRunUsd: DEFAULT_LIMITS.perRunUsd });
  assert.deepEqual(spendCaps(root, {}), { ...DEFAULT_LIMITS, ...MODEL_DEFAULTS });
  assert.deepEqual(spendCaps(root, LOOSEN), { ...DEFAULT_LIMITS, ...MODEL_DEFAULTS });
});

test("every model starts at a $3 monthly cap; the config sets one, the env only tightens", () => {
  const root = makeTempDir("limits-");
  assert.equal(modelCapOf(spendCaps(root, {}).perModelMonthUsd, "gpt-image-2.5-flare"), 3);
  setLimits(root, { perModelMonthlyUsd: { "gpt-image-2.5-flare": 8, bad: "x" } });
  assert.match(
    spendCaps(root, LOOSEN).configError,
    /perModelMonthlyUsd/,
    "a bad value fails closed",
  );
  setLimits(root, { perModelMonthlyUsd: { "gpt-image-2.5-flare": 8 } });
  const caps = spendCaps(root, LOOSEN).perModelMonthUsd;
  assert.equal(modelCapOf(caps, "gpt-image-2.5-flare"), 8);
  assert.equal(modelCapOf(caps, "gemini-3-pro-image"), 3);
  const tight = spendCaps(root, { JEN_MODEL_MONTHLY_BUDGET_USD: "1" }).perModelMonthUsd;
  assert.equal(modelCapOf(tight, "gpt-image-2.5-flare"), 1);
  assert.equal(modelCapOf(tight, "gemini-3-pro-image"), 1);
});

test("the project config sets the limits; an env can only tighten them", () => {
  const root = makeTempDir("limits-");
  setLimits(root, {
    requireApprovalAboveUsd: 2,
    monthlyBudgetUsd: 50,
    perRunUsd: 8,
    perDayUsd: 40,
  });
  assert.deepEqual(spendCaps(root, LOOSEN), {
    perRunUsd: 8,
    perDayUsd: 40,
    perMonthUsd: 50,
    approvalAboveUsd: 2,
    dailyPreapproval: true, // perDayUsd is set: the daily limit pre-approves
    ...MODEL_DEFAULTS,
  });
  const tight = spendCaps(root, { JEN_APPROVAL_ABOVE_USD: "0.1", JEN_MONTHLY_BUDGET_USD: "3" });
  assert.equal(tight.approvalAboveUsd, 0.1);
  assert.equal(tight.perMonthUsd, 3);
});

test("a config null turns a limit off; an env can turn it back on, never further off", () => {
  const root = makeTempDir("limits-");
  setLimits(root, { requireApprovalAboveUsd: null });
  assert.equal(spendCaps(root, {}).approvalAboveUsd, undefined);
  assert.equal(spendCaps(root, { JEN_APPROVAL_ABOVE_USD: "0.2" }).approvalAboveUsd, 0.2);
  assert.equal(spendCaps(root, { JEN_APPROVAL_ABOVE_USD: "-1" }).approvalAboveUsd, undefined);
  assert.equal(spendCaps(root, {}).perRunUsd, DEFAULT_LIMITS.perRunUsd, "run cap is never off");
});
