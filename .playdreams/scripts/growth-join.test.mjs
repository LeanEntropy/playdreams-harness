import assert from "node:assert/strict";
import { test } from "node:test";
import { ltvAtEvaluationDay } from "./growth-join.mjs";
import { round2, survivalAt } from "./solvency-report.mjs";

const baseline = { d1: 0.45, d7: 0.2, d30: 0.08 };
const verdict = {
  assumptions: { horizonDays: 30 },
  perSegment: { s: { spendTimeline: Array.from({ length: 31 }, (_, d) => d * 1.0) } }, // 1 USD/day
};
const model = { segments: [{ id: "s", share: 1 }], churn: { baseline } };

const survivalSum = (day) => {
  let sum = 0;
  for (let d = 1; d <= day; d++) sum += survivalAt(baseline, d) * 1;
  return round2(sum);
};

test("D7 LTV is the survival-weighted daily-spend sum, not the survivor-cumulative 7", () => {
  const ltv = ltvAtEvaluationDay(verdict, model, 7);
  assert.equal(ltv, survivalSum(7));
  assert.notEqual(ltv, 7);
  assert.ok(ltv <= 7 * 0.45, "every day from D1 on is weighted by survival <= d1");
});

test("segment share scales the survival-weighted sum and the day clamps to the horizon", () => {
  const half = { ...model, segments: [{ id: "s", share: 0.5 }] };
  assert.equal(ltvAtEvaluationDay(verdict, half, 7), round2(0.5 * survivalSum(7)));
  assert.equal(ltvAtEvaluationDay(verdict, model, 99), survivalSum(30));
});

test("a flat spendTimeline (no daily spend) yields zero LTV", () => {
  const flat = { ...verdict, perSegment: { s: { spendTimeline: Array(31).fill(0) } } };
  assert.equal(ltvAtEvaluationDay(flat, model, 7), 0);
});
