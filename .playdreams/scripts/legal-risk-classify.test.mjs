import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aggregateTally,
  COUNSEL_NOTICE,
  candidatesFromTrace,
  classifyAll,
  RISK_CLASSES,
  validateRecord,
} from "./legal-risk-classify.mjs";

const good = (over = {}) => ({
  claimId: "RULE-011",
  riskClass: "mechanic",
  rationale: "scoring arithmetic; rules and mechanics are not copyrightable",
  reviewedBy: "the user",
  reviewedAt: "2026-08-01",
  loadBearing: true,
  aggregateAxes: [],
  ...over,
});

test("a complete record validates", () => {
  assert.equal(validateRecord(good()).ok, true);
});

test("an enum with no rationale FAILS", () => {
  assert.ok(validateRecord(good({ rationale: "" })).errors.some((e) => /no rationale/.test(e)));
  assert.ok(
    validateRecord(good({ rationale: "short" })).errors.some((e) => /no rationale/.test(e)),
  );
});

test("uncertain is legitimate and it BLOCKS rather than forcing a choice", () => {
  const r = validateRecord(good({ riskClass: "uncertain" }));
  assert.equal(r.ok, false);
  assert.ok(r.blocking.some((b) => /do not force a choice/.test(b)));
  assert.deepEqual(r.errors, [], "uncertain is not an error — it is a blocking outcome");
});

test("a load-bearing 'mechanic' with no reviewer BLOCKS", () => {
  const r = validateRecord(good({ reviewedBy: null }));
  assert.ok(r.blocking.some((b) => /needs human review/.test(b)));
  // a non-load-bearing mechanic does not block on the reviewer
  assert.equal(validateRecord(good({ reviewedBy: null, loadBearing: false })).ok, true);
});

test("an out-of-enum riskClass fails", () => {
  assert.ok(
    validateRecord(good({ riskClass: "probably-fine" })).errors.some((e) =>
      /riskClass must be one of/.test(e),
    ),
  );
  assert.deepEqual(RISK_CLASSES, ["mechanic", "expression", "brand", "uncertain"]);
});

test("reviewedBy without reviewedAt is an unreviewable review record", () => {
  assert.ok(validateRecord(good({ reviewedAt: null })).errors.some((e) => /unreviewable/.test(e)));
});

test("an unknown aggregate axis is rejected", () => {
  assert.ok(
    validateRecord(good({ aggregateAxes: ["vibes"] })).errors.some((e) =>
      /unknown aggregate axis/.test(e),
    ),
  );
});

test("the aggregate tally counts axes and asks for review — it never scores", () => {
  const t = aggregateTally([
    good({ claimId: "A", aggregateAxes: ["screen-composition"] }),
    good({ claimId: "B", aggregateAxes: ["level-shape"] }),
    good({ claimId: "C", aggregateAxes: ["progression-theming"] }),
  ]);
  assert.equal(t.axesMatched, 3);
  assert.match(t.review, /REVIEW THIS WITH COUNSEL/);
  assert.match(t.review, /does not score it/);
  assert.ok(
    !/\d+\s*%|\bscore:\s*\d|risk level\b/i.test(t.review),
    "no numeric score may be emitted",
  );
  assert.equal(t.riskScore, undefined, "there is deliberately no score field to threshold on");
  assert.deepEqual(t.byAxis["screen-composition"], ["A"]);
  const small = aggregateTally([good({ aggregateAxes: ["naming"] })]);
  assert.match(small.review, /Reviewed, not scored/);
});

test("classifyAll surfaces the counsel notice and catches duplicates", () => {
  const r = classifyAll([good(), good()]);
  assert.equal(r.notice, COUNSEL_NOTICE);
  assert.ok(r.errors.some((e) => /duplicate classification/.test(e)));
  assert.equal(r.counts.mechanic, 2);
});

test("candidatesFromTrace produces UNREVIEWED candidates that block on load-bearing mechanics", () => {
  const cands = candidatesFromTrace({
    claims: [
      { id: "RULE-001", field: "f", loadBearing: true, riskClass: "mechanic" },
      { id: "FEEL-002", field: "g", loadBearing: false },
    ],
  });
  assert.equal(cands.length, 2);
  assert.equal(cands[0].reviewedBy, null);
  assert.equal(
    cands[1].riskClass,
    "uncertain",
    "no proposal means uncertain, and uncertain blocks",
  );
  const r = classifyAll(cands);
  assert.equal(r.ok, false);
  assert.ok(r.blocking.some((b) => /RULE-001/.test(b) && /needs human review/.test(b)));
  assert.ok(r.blocking.some((b) => /FEEL-002/.test(b)));
});
