#!/usr/bin/env node
// vfx-readiness — the deterministic "is the game far enough that feel/polish is worth offering?"
// check behind Jen's proactive VFX/juice nudge (the code analog of ui-screen-census's screen count).
// A VFX plan is offered when the CORE LOOP DEMONSTRABLY WORKS and no plan exists yet. Read-only,
// pure-ish (fsLike injectable), node:test-covered. Conservative by design: if it can't find a
// positive works-now signal it returns not-ready with reason — the banner then stays quiet.
//
// HEURISTIC (any ONE positive works-now signal) AND (no vfx-plan.json yet):
//   1. a feature reached `done` in scope-state (the reject->fix->done loop completed), OR
//   2. a visible feature is verified in feature-verify.json (smoke.ok && capture.pngPath — the
//      strongest "it runs and looks like something" signal), OR
//   3. a `first-playable`-or-later milestone (milestones.mjs KNOWN_PHASES) is logged in
//      milestones.jsonl — earlier phases such as `brief-approved` are NOT a works-now signal.
// The plan-absent guard means the offer stops once Jen writes the plan (and the scope-state
// vfxPlan.proposed one-shot in the banner stops it even earlier, on publish). Prototype-lane
// projects are NOT armed (fun first — juice planning is offered at /promote, as economy/growth).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { KNOWN_PHASES } from "./milestones.mjs";
import { ART_DIRECTION, FEATURE_VERIFY, MILESTONES, SCOPE_STATE } from "./paths.mjs";

// vfx-plan.json is a sibling of art-direction.json under JEN_DIR — derive its path from that
// constant so the two stay colocated even if JEN_DIR moves.
export const VFX_PLAN = ART_DIRECTION.replace(/art-direction\.json$/, "vfx-plan.json");

// Pure verdict over already-read facts. `worksSignal` is the first positive signal found (or null).
export function vfxReadyVerdict({
  featureDone = false,
  featureVerified = false,
  lane = "production",
  milestoneCount = 0,
  planExists = false,
} = {}) {
  if (planExists)
    return { ready: false, reason: "a vfx-plan.json already exists — nothing to offer" };
  if (lane === "prototype")
    return {
      ready: false,
      reason: "prototype lane — VFX/juice planning is offered at /promote (or on request)",
    };
  const worksSignal = featureDone
    ? "a feature reached 'done'"
    : featureVerified
      ? "a visible feature is verified (smoke + capture)"
      : milestoneCount > 0
        ? `${milestoneCount} milestone(s) logged`
        : null;
  if (!worksSignal)
    return {
      ready: false,
      reason: "no core-loop-works signal yet (no done/verified feature, no milestone)",
    };
  return {
    ready: true,
    reason: `core loop works (${worksSignal}) and no vfx-plan.json yet — offer a juice plan`,
  };
}

// Read the filesystem into the facts vfxReadyVerdict needs. Injectable fs for tests.
export function vfxReady({ root = ".", fsLike = nodeFs } = {}) {
  const J = (rel) => join(root, rel);
  const readJson = (rel) => {
    try {
      return JSON.parse(fsLike.readFileSync(J(rel), "utf8"));
    } catch {
      return null;
    }
  };

  const planExists = fsLike.existsSync(J(VFX_PLAN));

  const state = readJson(SCOPE_STATE);
  const featureDone = state?.feature?.status === "done";

  const fv = readJson(FEATURE_VERIFY);
  const featureVerified = !!(fv?.smoke?.ok === true && fv?.capture?.pngPath);

  // Only first-playable-and-later phases count; a malformed line is skipped, never a signal.
  const worksPhase = (line) => {
    try {
      return KNOWN_PHASES.includes(JSON.parse(line)?.phase);
    } catch {
      return false;
    }
  };
  let milestoneCount = 0;
  try {
    if (fsLike.existsSync(J(MILESTONES)))
      milestoneCount = fsLike
        .readFileSync(J(MILESTONES), "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim() && worksPhase(l)).length;
  } catch {
    /* unreadable milestones -> 0 */
  }

  const lane = state?.lane ?? "production";
  return vfxReadyVerdict({ featureDone, featureVerified, lane, milestoneCount, planExists });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const v = vfxReady({ root: i >= 0 ? argv[i + 1] : "." });
  console.log(JSON.stringify(v, null, 2));
  process.exit(0); // read-only probe — never a nonzero (not-ready is not an error)
}
