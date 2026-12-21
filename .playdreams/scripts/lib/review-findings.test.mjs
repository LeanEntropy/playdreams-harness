// @policy-test
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  openRejection,
  recordPendingReview,
  recordReviewOnStop,
  reviewVerdict,
} from "./review-findings.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("a conflict beyond the findings storage limit still rejects the review", () => {
  const root = makeTempDir("review-long-");
  recordPendingReview(root, "long", { features: ["F1"] });
  recordReviewOnStop(root, "long", ["VERDICT: pass", "x".repeat(200_000), "VERDICT: fail"]);
  assert.equal(openRejection(root, "F1").verdict, "fail");
});

test("later prose cannot reverse a review verdict", () => {
  assert.equal(
    reviewVerdict("VERDICT: fail\n…overall the verdict: pass the remaining criteria"),
    "fail",
  );
  assert.equal(reviewVerdict("I recommend a verdict: pass"), null);
  assert.equal(reviewVerdict("Verdict:\npass"), null);
  assert.equal(reviewVerdict("Verdict: passing"), null);
});

test("PASS-WITH-FIXES is a conditional pass, never a pass (H2)", () => {
  for (const [input, want] of [
    ["verdict: PASS-WITH-FIXES", "conditional-pass"],
    ["**Verdict:** pass", "pass"],
    ["## Verdict: pass", "pass"],
    ["verdict: pass", "pass"],
    ["> Verdict: conditional pass", "conditional-pass"],
    ["- **Verdict**: pass-with-notes", "conditional-pass"],
  ])
    assert.equal(reviewVerdict(input), want, input);
});

test("a PASS-WITH-FIXES re-review leaves the rejection open (H2)", () => {
  const root = makeTempDir("review-pwf-");
  recordPendingReview(root, "r1", { features: ["F1"] });
  recordReviewOnStop(root, "r1", ["verdict: fail"]);
  recordPendingReview(root, "r2", { features: ["F1"] });
  recordReviewOnStop(root, "r2", ["verdict: PASS-WITH-FIXES"]);
  const open = openRejection(root, "F1");
  assert.equal(open.open, true);
  assert.equal(open.verdict, "conditional-pass");
});

test("conflicting review verdicts fail in either order", () => {
  assert.equal(reviewVerdict("VERDICT: pass\nVERDICT: fail"), "fail");
  assert.equal(reviewVerdict("VERDICT: fail\nVERDICT: pass"), "fail");
  assert.equal(reviewVerdict("VERDICT: pass\n**Verdict**: conditional-pass"), "fail");
});

test("review verdicts allow repeated lines, case, bold labels and trailing findings", () => {
  assert.equal(reviewVerdict("  **Verdict** : PASS\r\nverdict: pass"), "pass");
  assert.equal(reviewVerdict("Verdict: conditional-pass — two findings"), "conditional-pass");
  assert.equal(reviewVerdict("No findings"), null);
});
