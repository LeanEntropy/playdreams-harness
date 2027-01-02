import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRecommendation, loadSpec } from "./store-spec.mjs";

// I103: Play's recommendation/featuring surfaces want a richer portrait set than the hard listing
// minimum (2). The spec carries that as an ADVISORY block, and checkRecommendation measures it.
const phone = () => loadSpec("play").assets.find((a) => a.key === "phoneScreenshots");
const shot = (i, width = 1080, height = 1920) => ({ name: `${i}.png`, width, height });

test("play spec: phoneScreenshots carries the recommendation block and the 20% band cap", () => {
  const a = phone();
  assert.equal(a.recommendation.minCount, 3);
  assert.equal(a.recommendation.orientation, "portrait");
  assert.deepEqual(a.recommendation.aspect, [9, 16]);
  assert.equal(a.recommendation.minWidth, 1080);
  assert.equal(a.recommendation.minHeight, 1920);
  assert.equal(a.taglineBand.maxHeightPct, 0.2);
});

test("a 2-shot portrait set passes the listing minimum but fails recommendation eligibility", () => {
  const files = [shot(1), shot(2)];
  const r = checkRecommendation(phone(), files);
  assert.equal(r.eligible, false);
  assert.equal(r.qualifying, 2);
  assert.equal(r.needed, 3);
  assert.match(r.problems.join(";"), /2 qualifying .* need 3/);
});

test("3 portrait 9:16 shots at or above 1080x1920 are eligible", () => {
  const r = checkRecommendation(phone(), [shot(1), shot(2), shot(3, 1440, 2560)]);
  assert.equal(r.eligible, true);
  assert.deepEqual(r.problems, []);
});

test("landscape, non-9:16 and undersized shots do not count toward eligibility", () => {
  const files = [shot(1), shot(2), shot(3, 1920, 1080), shot(4, 1080, 2160), shot(5, 720, 1280)];
  const r = checkRecommendation(phone(), files);
  assert.equal(r.qualifying, 2);
  assert.equal(r.eligible, false);
  assert.equal(r.rejected.length, 3);
});

test("a slot with no recommendation block is trivially eligible (nothing to recommend)", () => {
  const r = checkRecommendation({ key: "icon" }, []);
  assert.equal(r.eligible, true);
  assert.equal(r.needed, 0);
});
