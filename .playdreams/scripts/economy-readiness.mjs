#!/usr/bin/env node
// economy-readiness — the deterministic "is the project far enough that an economy model is worth
// offering?" check behind Civi's proactive economy nudge (pattern: vfx-readiness.mjs). The offer
// arms at the GDD/economy-design stage: production lane, Gate B stamped, GDD on disk, and no model
// authored yet. Prototype-lane projects are NOT armed (fun first — the offer belongs at /promote or
// on request). Read-only, fsLike injectable, conservative: no positive signal -> quiet banner.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ECONOMY_MODEL, resolveRead, SCOPE_STATE } from "./paths.mjs";

export const GDD_PATH = "docs/GDD.md";

// Pure verdict over already-read facts.
export function economyReadyVerdict({
  gddExists = false,
  gateBSatisfied = false,
  lane = "production",
  modelExists = false,
  proposed = false,
} = {}) {
  if (proposed)
    return {
      ready: false,
      reason: "economy model already offered (economyModel.proposed) — one-shot spent",
    };
  if (modelExists)
    return { ready: false, reason: "an economy-model.json already exists — nothing to offer" };
  if (lane === "prototype")
    return {
      ready: false,
      reason: "prototype lane — economy modeling is offered at /promote (or on request)",
    };
  if (!gddExists)
    return {
      ready: false,
      reason: "no docs/GDD.md yet — the model formalizes the GDD's monetization intent",
    };
  if (!gateBSatisfied) return { ready: false, reason: "Gate B (GDD) not stamped yet" };
  return {
    ready: true,
    reason:
      "GDD approved (Gate B) and no economy-model.json yet — offer Civi's economy-model-generation pass (advisory)",
  };
}

// Read the filesystem into the facts economyReadyVerdict needs. Injectable fs for tests.
export function economyReady({ root = ".", fsLike = nodeFs } = {}) {
  let state = null;
  try {
    state = JSON.parse(fsLike.readFileSync(resolveRead(join(root, SCOPE_STATE)), "utf8"));
  } catch {
    /* no ledger yet -> production-lane defaults below */
  }
  return economyReadyVerdict({
    gddExists: fsLike.existsSync(join(root, GDD_PATH)),
    gateBSatisfied: (state?.gates?.B_gdd?.status ?? "pending") !== "pending",
    lane: state?.lane ?? "production",
    modelExists: fsLike.existsSync(join(root, ECONOMY_MODEL)),
    proposed: !!state?.economyModel?.proposed,
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const v = economyReady({ root: i >= 0 ? argv[i + 1] : "." });
  console.log(JSON.stringify(v, null, 2));
  process.exit(0); // read-only probe — never a nonzero (not-ready is not an error)
}
