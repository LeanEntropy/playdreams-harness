#!/usr/bin/env node
// growth-readiness — the deterministic "is the project far enough that a growth positioning pass is
// worth offering?" check behind Dani's proactive nudge (pattern: economy-readiness.mjs). The offer
// arms at the GDD/positioning stage: production lane, Gate B stamped, GDD on disk, and no growth
// model authored yet. There is deliberately NO economy-model precondition — positioning is authored
// from the GDD + pillars, not from LTV (the LTV join is growth-review.mjs's job, later and
// independent). Prototype-lane projects are NOT armed (fun first — the offer belongs at /promote or
// on request). Read-only, fsLike injectable, conservative: no positive signal -> quiet banner.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { GROWTH_MODEL, resolveRead, SCOPE_STATE } from "./paths.mjs";

export const GDD_PATH = "docs/GDD.md";

// Pure verdict over already-read facts.
export function growthReadyVerdict({
  gddExists = false,
  gateBSatisfied = false,
  lane = "production",
  modelExists = false,
  proposed = false,
} = {}) {
  if (proposed)
    return {
      ready: false,
      reason: "growth model already offered (growthModel.proposed) — one-shot spent",
    };
  if (modelExists)
    return { ready: false, reason: "a growth-model.json already exists — nothing to offer" };
  if (lane === "prototype")
    return {
      ready: false,
      reason: "prototype lane — positioning is offered at /promote (or on request)",
    };
  if (!gddExists)
    return {
      ready: false,
      reason: "no docs/GDD.md yet — positioning is authored from the GDD + pillars",
    };
  if (!gateBSatisfied) return { ready: false, reason: "Gate B (GDD) not stamped yet" };
  return {
    ready: true,
    reason:
      "GDD approved (Gate B) and no growth-model.json yet — offer Dani's growth-model-generation pass (positioning; advisory)",
  };
}

// Read the filesystem into the facts growthReadyVerdict needs. Injectable fs for tests.
export function growthReady({ root = ".", fsLike = nodeFs } = {}) {
  let state = null;
  try {
    state = JSON.parse(fsLike.readFileSync(resolveRead(join(root, SCOPE_STATE)), "utf8"));
  } catch {
    /* no ledger yet -> production-lane defaults below */
  }
  return growthReadyVerdict({
    gddExists: fsLike.existsSync(join(root, GDD_PATH)),
    gateBSatisfied: (state?.gates?.B_gdd?.status ?? "pending") !== "pending",
    lane: state?.lane ?? "production",
    modelExists: fsLike.existsSync(join(root, GROWTH_MODEL)),
    proposed: !!state?.growthModel?.proposed,
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  console.log(JSON.stringify(growthReady({ root: i >= 0 ? argv[i + 1] : "." }), null, 2));
  process.exit(0); // read-only probe — never a nonzero (not-ready is not an error)
}
