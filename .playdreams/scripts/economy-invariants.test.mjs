import assert from "node:assert/strict";
import { test } from "node:test";
import { benchmarkEntries } from "./economy-invariants.mjs";
import { provenanceSummary } from "./solvency-report.mjs";

const model = {
  progression: {
    tiers: [
      {
        upTo: 20,
        winRate: { value: 0.8, source: "genre-guide" },
        minutesPerAttempt: { value: 3, source: "direct" },
      },
      { upTo: 50, winRate: { value: 0.65, source: "genre-guide" }, minutesPerAttempt: 4 },
    ],
  },
};

test("benchmarkEntries walks progression.tiers[i].minutesPerAttempt", () => {
  const paths = benchmarkEntries(model).map((e) => e.path);
  assert.ok(paths.includes("progression.tiers[0].minutesPerAttempt"));
  assert.ok(paths.includes("progression.tiers[1].minutesPerAttempt"));
});

test("the minutesPerAttempt provenance stamp reaches the summary", () => {
  const p = provenanceSummary(model);
  assert.equal(p.direct, 1, "the stamped minutesPerAttempt counts as direct");
  assert.equal(p["genre-guide"], 2);
  assert.deepEqual(p.unlabeled, ["progression.tiers[1].minutesPerAttempt"]);
});
