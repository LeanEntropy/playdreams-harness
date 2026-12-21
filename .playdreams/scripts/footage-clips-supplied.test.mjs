// Insights A23: `--supplied` accepted a catalogue clip the genre trigger did not select (loss, idle
// for hc-tap), but only genre-selected clips were kept, so its unlocks never reached
// resolvedDimensions. A clip the user actually filmed is evidence whether or not the genre asked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLIP_KINDS } from "./footage-clip-catalogue.mjs";
import { clipApplies, deriveClipPlan } from "./footage-clips.mjs";

const fixed = () => "2026-11-02T00:00:00.000Z";

test("a supplied clip the genre did not select is in the plan and resolves its dimensions", () => {
  const loss = CLIP_KINDS.find((c) => c.id === "loss");
  assert.equal(clipApplies(loss, {}), false, "precondition: no genre text selects `loss`");
  const plan = deriveClipPlan({ supplied: ["loss"], now: fixed });
  const clip = plan.clips.find((c) => c.id === "loss");
  assert.ok(clip, "supplied clip listed");
  assert.equal(clip.supplied, true);
  for (const d of loss.unlocks) {
    assert.ok(plan.resolvedDimensions.includes(d), `${d} resolved`);
    assert.ok(!plan.gaps.some((g) => g.dimension === d), `${d} not a gap`);
  }
});

test("an unsupplied, unselected clip is still left out", () => {
  const plan = deriveClipPlan({ supplied: [], now: fixed });
  assert.equal(
    plan.clips.some((c) => c.id === "loss"),
    false,
  );
});
