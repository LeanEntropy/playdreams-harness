import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { summarize, verifyFreeze } from "./art-regrade.mjs";

const TEXT = '{"entities":[]}';
const SHA = createHash("sha256").update(TEXT).digest("hex");

test("the freeze check passes only on the exact frozen bytes", () => {
  assert.equal(verifyFreeze(TEXT, { sha256: SHA }).ok, true);
  const moved = verifyFreeze(`${TEXT} `, { sha256: SHA });
  assert.equal(moved.ok, false);
  assert.equal(moved.expected, SHA);
  assert.notEqual(moved.actual, SHA);
});

const REPORT = {
  summary: { matched: 7, mismatched: 0, missing: 0, blockingFindings: 0 },
  assetCoverage: { total: 13, oneSlot: 13, noSlot: [], ambiguous: [] },
};
const BASELINE = {
  summary: { matched: 1, mismatched: 6, missing: 0, blockingFindings: 11 },
  assetCoverage: { total: 13, oneSlot: 3, noSlot: ["shelf-bar"], ambiguous: [] },
};

test("the summary carries the baseline alongside the new number", () => {
  const s = summarize(REPORT, BASELINE);
  assert.equal(s.oneSlot, 13);
  assert.equal(s.total, 13);
  assert.equal(s.baseline.oneSlot, 3);
  assert.equal(s.baseline.blockingFindings, 11);
});

test("no baseline is reported as null rather than as a zero", () => {
  assert.equal(summarize(REPORT, null).baseline, null);
});

// An asset matched to SEVERAL slots is not a better result than one matched to none —
// it is the same ambiguity wearing a different hat, and the summary must not hide it.
test("ambiguous assets are surfaced, not folded into the headline", () => {
  const s = summarize(
    {
      ...REPORT,
      assetCoverage: { total: 13, oneSlot: 11, noSlot: [], ambiguous: ["badge-disc", "shelf-bar"] },
    },
    BASELINE,
  );
  assert.equal(s.oneSlot, 11);
  assert.deepEqual(s.ambiguous, ["badge-disc", "shelf-bar"]);
});
