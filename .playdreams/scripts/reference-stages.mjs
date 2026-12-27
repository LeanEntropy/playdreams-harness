#!/usr/bin/env node
// reference-stages — stage state DERIVED from the artifacts that already exist and already
// validate. There is no ledger.
//
//   node .playdreams/scripts/reference-stages.mjs [--root <dir>]
//
// WHAT THIS REPLACES, AND WHY IT IS SMALLER. `reference-workflow.mjs` kept a parallel
// seven-stage ledger with declared predecessors. It never recorded a single stage on a real
// run and could not have: `absence-list` needed `intake`, nothing in production stamped
// `intake`, so every producer's `stampOwnStage()` returned `{stamped:false}` and every caller
// swallowed it. Route success never depended on a `verified` stamp. It was a second source of
// truth that nothing had ever written to and nothing consulted.
//
// THE RULE THAT REPLACES IT: a stage happened if its artifact exists and validates. That is
// not a weaker claim than a stamp — it is a stronger one. A stamp says "somebody ran a
// command"; a validated artifact says "the work produced something that still holds now". And
// it cannot drift from the work, because it IS the work.
//
// THREE DERIVATIONS, NOT SEVEN STAGES. Stage state exists only where something gates on it:
//   productionMayStart — the absence list permits production AND the measurements validate
//   workRemaining      — what the design names that the build does not have
//   mayFinish          — the route result is fresh and complete AND nothing is outstanding
// Deriving a stage nothing gates on would rebuild the ledger as a function instead of a file.
//
// WHY THE THIRD ONE WAS ADDED. The first two both answer "may we?" and neither answers "is
// anything left?", so the route stopped at every phase boundary with the next action already
// known, and `mayFinish` went true over a written, agreed, unimplemented spec — a refuted
// core mechanic and a material spec both reached documents and commits without reaching
// code. `workRemaining` is derived the same way as everything else here (see
// reference-work.mjs): from the manifest the design owns, the absence list's recorded scope
// reductions, the reference tables and the engine project on disk — never from a stamp.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ABSENCE_LIST, absenceVerdict } from "./reference-absence.mjs";
import { loadMeasurements, measurementsVerdict } from "./reference-measurements.mjs";
import { workVerdict } from "./reference-work.mjs";

// Re-exported, not re-declared: reference-absence.mjs owns the path it validates.
export { ABSENCE_LIST } from "./reference-absence.mjs";
export const MEASUREMENTS = ".playdreams/var/reference/measurements.json";
export const ROUTE_RESULT = "results/reference-route.json";

const readJson = (p) => {
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  } catch {
    return null;
  }
};

/**
 * Derived state. Every field carries WHY, because "false" with no reason is the kind of
 * answer that gets worked around rather than fixed.
 */
export function stageState({ root = "." } = {}) {
  const absenceDoc = readJson(join(root, ABSENCE_LIST));
  const absence = absenceVerdict(absenceDoc, {});
  const measurementsFile = loadMeasurements(join(root, MEASUREMENTS));
  const measurements = measurementsVerdict(measurementsFile.doc);

  const blockers = [];
  if (!absenceDoc)
    blockers.push(`no absence list at ${ABSENCE_LIST} — production may not start without one`);
  else if (!absence.productionMayStart)
    blockers.push(
      `the absence list does not permit production: ${[...absence.problems, ...absence.blockers].slice(0, 2).join(" · ")}`,
    );
  if (!measurements.ok)
    blockers.push(
      `the measurement ledger does not validate: ${measurements.problems.slice(0, 2).join(" · ")} — the brief rests on these numbers`,
    );

  const routeResult = readJson(join(root, ROUTE_RESULT));
  // ── READ THIS BEFORE WIRING `mayFinish` INTO ANY HOOK ────────────────────────────────────────
  // `workVerdict()` has NO LANE GUARD, deliberately: an absent mechanics manifest is treated as
  // OUTSTANDING WORK, because "nobody wrote the manifest" and "there is nothing left to build"
  // must never produce the same answer — that equivalence is the shape of every vacuous pass this
  // module exists to refuse. The consequence is exact and unforgiving: on any project WITHOUT
  // `.playdreams/var/reference/mechanics-manifest.json` — which is every project outside the
  // reference lane, since only /start-from-reference ever authors one — `workRemaining` is
  // non-empty and `mayFinish` is structurally false, forever.
  //
  // That is safe TODAY only because nothing automatic calls this: `stageState()` is invoked by a
  // human or an agent running the CLI per the /start-from-reference doctrine, and the CLI's own
  // exit code keys off `productionMayStart`, never off `mayFinish`. Nothing under
  // .playdreams/hooks/ imports this module — verified, and it must stay that way unguarded.
  //
  // So if `mayFinish` is ever promoted to a gate (the natural next step, matching how
  // verify-feature-gate.mjs already enforces the separate route-completion check), the CALLER must
  // first check `scope-state.mode === "reference"` and skip this entirely otherwise. The guard
  // belongs at the caller and NOT inside `workVerdict()` — materiality's rule is universal and
  // correctly un-laned; the manifest-based rule below is lane-specific. Wire it without that guard
  // and every ordinary project in the harness reads as permanently unfinished on the first run.
  const work = workVerdict({ root, absenceDoc });
  return {
    productionMayStart: blockers.length === 0,
    blockers,
    // Evidence, not a stamp: what was found and whether it holds.
    artifacts: {
      absenceList: {
        path: ABSENCE_LIST,
        present: Boolean(absenceDoc),
        valid: absence.productionMayStart,
      },
      measurements: {
        path: MEASUREMENTS,
        present: measurementsFile.state === "present",
        valid: measurements.ok,
      },
      mechanicsManifest: {
        path: work.manifest.path,
        present: work.manifest.present,
        valid: work.ok,
      },
      routeResult: {
        path: ROUTE_RESULT,
        present: Boolean(routeResult),
        ok: routeResult?.ok === true,
      },
    },
    // Outstanding work does NOT block production — a build with work left is the normal
    // state of a build. It blocks FINISHING, which is the claim that was being made falsely.
    workRemaining: work.workRemaining,
    work,
    mayFinish: routeResult?.ok === true && work.workRemaining.length === 0,
    terminal: routeResult
      ? routeResult.mayClaimVerified === true
        ? "done"
        : "done-unvalidated"
      : "not-run",
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const s = stageState({ root: i >= 0 ? argv[i + 1] : "." });
  // --json exists so the route's own loop can READ its exit condition rather than a human
  // reading it off a console line. "Run until workRemaining is empty" needs a machine answer.
  if (argv.includes("--json")) {
    console.log(JSON.stringify(s, null, 2));
    process.exit(s.productionMayStart ? 0 : 1);
  }
  for (const [name, a] of Object.entries(s.artifacts))
    console.log(
      `  ${a.present ? ((a.valid ?? a.ok) ? "[V]" : "[X]") : "[ ]"} ${name.padEnd(18)} ${a.path}${a.present ? "" : " — absent"}`,
    );
  console.log(
    `[stages] productionMayStart=${s.productionMayStart}  workRemaining=${s.workRemaining.length}  mayFinish=${s.mayFinish}  terminal=${s.terminal}`,
  );
  for (const b of s.blockers) console.error(`  - ${b}`);
  // Printed on the same run as the blockers, and never behind a flag: the loop's exit
  // condition is the one thing a phase boundary must not be able to skip reading.
  for (const w of s.workRemaining) console.error(`  ! ${w.status} ${w.id} — ${w.why}`);
  process.exit(s.productionMayStart ? 0 : 1);
}
