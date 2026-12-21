// Stop hook: "the GDD holds systems, not values" made structural (doctrine Non-negotiable #8). When a
// production project has a docs/GDD.md and is UNDER THE RULE, the tuned numbers must live in a
// committed base docs/balancing.csv — the GDD names the parameters, the sheet holds the values. This
// gate blocks turn-end until that base sheet exists and validates.
//
// GRANDFATHER / FAIL-OPEN (director decision #3): it NEVER forces an existing project to create a
// sheet. It requires emission ONLY when scope-state marks the project `balancing.required` — new
// projects (initState) and projects that ran balancing-seed. A project whose production GDD predates
// this change reads required:false and is skipped. An existing balancing sheet under ANY name is
// accepted via the optional pointer (scope-state balancing.sheet OR config.balancingSheet): when it
// exists, the gate is satisfied without touching the canonical filename. When in doubt it fails open.
//
// Modeled on verify-feature-gate.mjs / projection-drift-gate.mjs: routed through stop-dispatch.mjs
// (which supplies the loop-guard stand-down and the coherence precondition); the standalone entrypoint
// below survives for pre-consolidation SEED_IF_ABSENT settings that still point straight here.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { validateBalancing } from "../scripts/balancing-validate.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { readConfig } from "../scripts/game-dir.mjs";
import { SCOPE_STATE } from "../scripts/paths.mjs";
import { balancingRequired, balancingSheet } from "../scripts/scope-state.mjs";
import {
  analysedRoot,
  checkCoherence,
  hookRootOf,
  incoherenceDiagnostic,
  standDownNote,
} from "./hook-coherence.mjs";

export const CANONICAL_SHEET = "docs/balancing.csv";
const GDD = "docs/GDD.md";

// The Stop-hook block message (Claude Code reads {decision:"block", reason}).
export function blockPayload(reason) {
  return { decision: "block", reason };
}

// Pure-ish decision over the project root. Returns { block, payload?, skipReason? }. Reads files and
// the ledger defensively — any surprise means SKIP (fail open), never a trap.
export function runBalancingGate({ cwd = process.cwd() } = {}) {
  const readJson = (p) => {
    try {
      return JSON.parse(nodeFs.readFileSync(p, "utf8"));
    } catch {
      return null;
    }
  };
  const state = readJson(nodePath.join(cwd, SCOPE_STATE));
  if (!state) return { block: false, skipReason: "no scope ledger (not a harness project)" };
  const lane = state.lane ?? "production";
  if (lane !== "production")
    return { block: false, skipReason: `lane ${lane} (gate is production-only)` };
  // THE GRANDFATHER SWITCH: only projects born/adopted under the rule are enforced.
  if (!balancingRequired(state))
    return { block: false, skipReason: "project predates the balancing rule (grandfathered)" };
  if (!nodeFs.existsSync(nodePath.join(cwd, GDD)))
    return { block: false, skipReason: "no docs/GDD.md yet (nothing to balance)" };

  // An existing sheet under ANY name satisfies the rule — check the pointer first.
  const cfg = readConfig(cwd);
  const pointer =
    balancingSheet(state) ?? (typeof cfg?.balancingSheet === "string" ? cfg.balancingSheet : null);
  if (pointer && nodeFs.existsSync(nodePath.join(cwd, pointer)))
    return { block: false, skipReason: `balancing sheet present at ${pointer} (pointer)` };

  const canonical = nodePath.join(cwd, CANONICAL_SHEET);
  if (nodeFs.existsSync(canonical)) {
    const v = validateBalancing(nodeFs.readFileSync(canonical, "utf8"));
    if (v.ok) return { block: false, skipReason: `${CANONICAL_SHEET} present and valid` };
    return {
      block: true,
      payload: blockPayload(
        `${CANONICAL_SHEET} exists but does not validate (${v.errors.length} error(s)): ${v.errors.slice(0, 4).join("; ")}${v.errors.length > 4 ? " …" : ""}. ` +
          "Fix it (node .playdreams/scripts/balancing-validate.mjs), then finish.",
      ),
    };
  }

  return {
    block: true,
    payload: blockPayload(
      "The GDD holds systems, not values — the tuned numbers belong in a committed docs/balancing.csv, " +
        "which does not exist. Seed it from the parameters the GDD names: " +
        "`node .playdreams/scripts/balancing-seed.mjs` (add rows with --param, or --from-gdd to extract from docs), " +
        "then finish. (An existing sheet under another name? Point at it via config.balancingSheet or scope-state balancing.sheet.)",
    ),
  };
}

// KEPT as an executable entrypoint even though stop-dispatch.mjs runs this gate in-process:
// .claude/settings.json is SEED_IF_ABSENT, so a customized-settings project keeps wiring that points
// straight here and never receives the dispatcher. Same loop guard + coherence precondition.
if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson, logHookGateEvent } = await import("./hook-io.mjs");
    const payload = await readStdinJson();
    const stopHookActive = payload?.stop_hook_active === true;
    const cwd = analysedRoot(payload);
    const coherence = checkCoherence({ hookRoot: hookRootOf(import.meta.url), projectRoot: cwd });
    if (!coherence.coherent) {
      process.stderr.write(incoherenceDiagnostic(coherence, "gdd-balancing"));
      await logHookGateEvent("gdd-balancing", "not-evaluated", {
        root: cwd,
        hookRoot: coherence.hookRoot,
        projectRoot: coherence.projectRoot,
        hookVersion: coherence.hookVersion ?? "",
        projectVersion: coherence.projectVersion ?? "",
      });
      process.exit(0);
    }
    const r = runBalancingGate({ cwd });
    if (r.skipReason) {
      process.stderr.write(`[gdd-balancing-gate] skip: ${r.skipReason}\n`);
      process.exit(0);
    }
    if (r.block) {
      if (stopHookActive) {
        process.stderr.write(standDownNote("[gdd-balancing-gate]", "gdd-balancing"));
        await logHookGateEvent("gdd-balancing", "standdown", { root: cwd });
        process.exit(0);
      }
      await logHookGateEvent("gdd-balancing", "block", { root: cwd });
      process.stdout.write(JSON.stringify(r.payload));
      process.exit(0); // the JSON carries the block; do not also hard-fail
    }
    process.exit(0);
  } catch (err) {
    // Fail open — a hook crash must never trap the session.
    process.stderr.write(`[gdd-balancing-gate] skip (error): ${err?.message ?? err}\n`);
    process.exit(0);
  }
}
