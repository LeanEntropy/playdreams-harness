// verify-feature-checks — the per-section CHECKS table and its re-derivation helpers, split out of
// verify-feature.mjs (300-line cap). featureVerdict imports CHECKS; the helpers stay module-local.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { readContract } from "./lib/feature-contract-store.mjs";

// The full sha256 of a file (matches feature-verify-record's stampProvenance), or null if unreadable.
const pngSha256File = (p) => {
  try {
    return statSync(p).isFile() ? createHash("sha256").update(readFileSync(p)).digest("hex") : null;
  } catch {
    return null;
  }
};
//
// Each check returns { why, basis }: `why` is null on a pass, `basis` says how that was decided.
//   "re-judged"  — the recorded EVIDENCE ARTIFACT was re-read from disk and re-decided here
//                  (capture's PNG; playerDriven's frame burst).
//   "re-derived" — no external artifact is recorded, but the record's own numbers must agree with its
//                  own verdict, so an `ok:true` contradicted by its own fields fails.
//   "as-written" — nothing to re-read and nothing to cross-check. Trusted, but SAID SO.

const HOLLOW =
  'hollow smoke — no [SMOKE-PROGRESS] state delta was proven during the soak (see the boot-smoke SKILL, "Progression floor")';

// run-smoke's no-GUT fallback (I050) records mode:"boot_only" / full:false: a plain headless
// boot of the main scene plus an error scan. That is a REAL runtime gate but a NARROWER one —
// no test ran, no screen was walked, no state progressed — and it carries no `progress` block,
// so the hollow floor above never even fires on it. The gate refuses it OUTRIGHT rather than
// downgrading to a "trusted" pass: it would otherwise certify a feature over strictly LESS
// evidence than the hollow smoke that is already refused two lines up. It traps nobody —
// `--record-tests` has no boot-only fallback, so a project with no GUT already cannot produce
// a passing `tests` record, and the turn-end Stop gate skips the prototype lane entirely.
const BOOT_ONLY_REFUSED =
  'boot-only smoke (mode "boot_only", full:false) — a plain headless boot + error scan: NO test ' +
  "ran, NO screen was walked and NO state progression was proven, so it cannot stand in for the " +
  "full boot-smoke this gate requires. Install addons/gut/ and re-run " +
  "`node .playdreams/scripts/run-smoke.mjs`.";

// The three sections every visible feature owes.
export const REQUIRED = ["smoke", "tests", "capture"];

// The two FOOTAGE-DERIVED sections, required ONLY when scope-state records a validated
// reference intake (`referenceIntake.status === "validated"`). They exist because a
// footage-derived build was twice reported ready while failing a property nothing measured:
//   playerDriven — pressing Play ran the conformance driver, not the game (player-driven.mjs)
//   artWired     — 100% greybox shipped alongside 27 unwired reference images (art-wired.mjs)
// Scoped, so an ordinary game project's turn-end gate is byte-identical to before.
export const FOOTAGE_REQUIRED = ["playerDriven", "artWired"];

/** The sections owed: the base three, the footage pair, and featureChecks when the contract owes it. */
export const requiredSections = (footage, featureChecks) => [
  ...REQUIRED,
  ...(footage ? FOOTAGE_REQUIRED : []),
  ...(featureChecks ? ["featureChecks"] : []),
];

/** The block-message hint when the feature's contract checks are missing. */
export const checksRemedy = (verdict) =>
  verdict.missing?.includes("featureChecks")
    ? " Feature contract checks: `node .playdreams/scripts/feature-checks.mjs run --feature <ID>`."
    : "";

// Each check returns { why, basis }: `why` is null on a pass, `basis` says how that was decided.
export const CHECKS = {
  smoke: (rec) => {
    if (rec.ok !== true)
      return { why: `recorded ok:false (status ${rec.status ?? "?"})`, basis: "re-derived" };
    // MODE FLOOR: a narrow boot-only run is never a full smoke, however green (see above).
    if (rec.full === false || rec.mode === "boot_only" || rec.status === "boot_only")
      return { why: BOOT_ONLY_REFUSED, basis: "re-derived" };
    // G5: a tool-authored ok:true is only worth as much as the smoke behind it.
    if (rec.progress && rec.progress.stateDelta !== true)
      return { why: rec.note ?? HOLLOW, basis: "re-derived" };
    // Re-derive the verdict from the record's OWN numbers: an ok:true that its own error/exit
    // counts contradict is a record the writer got wrong (or a hand-written one).
    const contradiction = countsContradiction(rec);
    if (contradiction) return { why: contradiction, basis: "re-derived" };
    return { why: null, basis: hasCounts(rec) ? "re-derived" : "as-written" };
  },
  tests: (rec) => {
    if (rec.ok !== true)
      return { why: `recorded ok:false (exit ${rec.exitCode ?? "?"})`, basis: "re-derived" };
    const contradiction = countsContradiction(rec) ?? collectionContradiction(rec);
    if (contradiction) return { why: contradiction, basis: "re-derived" };
    return {
      why: null,
      basis: hasCounts(rec) || rec.collected ? "re-derived" : "as-written",
    };
  },
  capture: (rec, { judgeFn, smoke }) => {
    if (!rec.pngPath) return { why: "no pngPath recorded", basis: "re-judged" };
    const pv = judgeFn(rec.pngPath);
    if (pv?.ok !== true)
      return {
        why: `the recorded PNG no longer passes the pixel floor: ${pv?.reason ?? "unjudgeable"}`,
        basis: "re-judged",
      };
    // BOUND TO THE TREE THAT RENDERED IT (Task 1.7). When the runner stamped provenance, two bonds
    // must still hold: the PNG's BYTES (a swapped frame at the same path is refused) and the source
    // REVISION agreeing with the smoke's (two artifacts that describe different trees cannot both be
    // this feature's evidence). A record with no provenance keeps the old present-and-judged pass.
    const prov = rec.provenance;
    if (prov?.pngSha256) {
      const now = pngSha256File(rec.pngPath);
      if (now && now !== prov.pngSha256)
        return {
          why: `the recorded pngSha256 ${prov.pngSha256.slice(0, 12)} no longer matches the file on disk (${now.slice(0, 12)}) — the capture was swapped after it was recorded`,
          basis: "re-judged",
        };
    }
    const smokeRev = smoke?.provenance?.revision;
    if (prov?.revision && smokeRev && prov.revision !== smokeRev)
      return {
        why: `the capture was taken at source revision ${prov.revision} but the smoke ran at ${smokeRev} — the two describe different trees; re-run the capture against the current build`,
        basis: "re-derived",
      };
    return { why: null, basis: "re-judged" };
  },
  playerDriven: (rec, { framesJudgeFn }) => {
    if (rec.ok !== true)
      return {
        why: `recorded ok:false (${rec.verdict ?? "?"}) — ${rec.reason ?? "the game drives itself on a bare launch"}`,
        basis: "re-derived",
      };
    const paths = Array.isArray(rec.pngPaths) ? rec.pngPaths : [];
    // No frames recorded => the behavioural half left no evidence at all. That is exactly the
    // record shape a synthetic run authors, and it must not read as a re-judged pass.
    if (!paths.length)
      return {
        why: "recorded ok:true with no pngPaths — the behavioural check left no frames to re-judge; re-run with --run (or --frames) so the evidence travels with the record",
        basis: "re-judged",
      };
    // A "burst" of the SAME file repeated is one frame counted twice, not samples spaced in
    // time — the literal `--frames a.png a.png --record` fake. Distinct paths, always.
    const distinct = new Set(paths.map((p) => String(p).replaceAll("\\", "/")));
    if (distinct.size < 2)
      return {
        why: `recorded ${paths.length} frame path(s) but only ${distinct.size} distinct file(s) — a repeated frame is not a burst spaced in time`,
        basis: "re-judged",
      };
    const v = framesJudgeFn(paths);
    if (v?.ok === true) return { why: null, basis: "re-judged" };
    return {
      why: `the recorded frames no longer re-judge as player-driven: ${v?.reason ?? "unjudgeable"}`,
      basis: "re-judged",
    };
  },
  // D10: the controls witness re-derives `ok` from its own results — every declared witness must have
  // passed and none may be unverifiable. A record that says ok:true over a failing or unjudged witness
  // is refused, the same shape as the other re-derived rows.
  controlsWitness: (rec) => {
    if (rec.ok !== true)
      return {
        why: `recorded ok:false (status ${rec.status ?? "?"}) — a real input must move a gameplay consequence`,
        basis: "re-derived",
      };
    const results = Array.isArray(rec.results) ? rec.results : [];
    if (!results.length)
      return {
        why: "recorded ok:true with no witness results — a suite that measured nothing is not a pass",
        basis: "re-derived",
      };
    const bad = results.filter((r) => r?.ok !== true);
    if (bad.length)
      return {
        why: `recorded ok:true but ${bad.length}/${results.length} witness(es) did not pass — the record contradicts itself`,
        basis: "re-derived",
      };
    return { why: null, basis: "re-derived" };
  },
  // Stage 4: the contract's executable checks (feature-checks.mjs). Re-derived against the CURRENT
  // contract: the record must name this feature and its current revision (a contract edit since the
  // run makes it stale), and every required check must carry its own `pass` result.
  featureChecks: (rec, { featureChecks: want }) => {
    const why = (w) => ({ why: w, basis: "re-derived" });
    if (want && rec.feature !== want.feature)
      return why(`recorded for feature ${rec.feature ?? "none"}, not ${want.feature}`);
    if (want && rec.contractRevision !== want.contractRevision)
      return why(
        `ran against contract revision ${rec.contractRevision ?? "?"}, but the contract is now at ${want.contractRevision} — re-run feature-checks.mjs run --feature ${want.feature}`,
      );
    const results = Array.isArray(rec.results) ? rec.results : [];
    const byId = new Map(results.map((r) => [r?.check, r]));
    const notPassed = (want?.required ?? results.map((r) => r?.check)).filter(
      (id) => byId.get(id)?.status !== "pass",
    );
    if (!results.length) return why("recorded no check results — nothing was run");
    if (notPassed.length)
      return why(
        `required check(s) not passing: ${notPassed.map((id) => `${id} (${byId.get(id)?.status ?? "not run"})`).join(", ")}`,
      );
    if (rec.ok !== true) return why("recorded ok:false — the record contradicts its results");
    return { why: null, basis: "re-derived" };
  },
  artWired: (rec) => {
    if (rec.ok !== true)
      return {
        why: `recorded ok:false — ${rec.reason ?? `only ${rec.wired ?? "?"}/${rec.imageSlots ?? "?"} image slots hold real art`}`,
        basis: "re-derived",
      };
    // Re-derive: ok:true means EVERY image slot holds real art. The record carries both counts,
    // so a green flag over an unwired slot is decidable here without re-reading the project.
    const { wired, imageSlots, wiredFraction } = rec;
    if (Number.isFinite(wired) && Number.isFinite(imageSlots)) {
      if (wired !== imageSlots)
        return {
          why: `recorded ok:true but only ${wired}/${imageSlots} image slots are wired — the record contradicts itself`,
          basis: "re-derived",
        };
      if (
        Number.isFinite(wiredFraction) &&
        imageSlots > 0 &&
        Math.abs(wiredFraction - wired / imageSlots) > 1e-6
      )
        return {
          why: `recorded wiredFraction ${wiredFraction} does not match ${wired}/${imageSlots} — the record contradicts itself`,
          basis: "re-derived",
        };
      return { why: null, basis: "re-derived" };
    }
    return { why: null, basis: "as-written" };
  },
};

// Does the record carry numbers a verdict can be re-derived from at all?
function hasCounts(rec) {
  return Number.isFinite(rec.errorCount) || Number.isFinite(rec.exitCode);
}

// An ok:true that the record's own exit/error counts contradict.
function countsContradiction(rec) {
  if (Number.isFinite(rec.errorCount) && rec.errorCount > 0)
    return `recorded ok:true over ${rec.errorCount} runtime error(s) — the record contradicts itself`;
  if (Number.isFinite(rec.exitCode) && rec.exitCode !== 0)
    return `recorded ok:true over exit code ${rec.exitCode} — the record contradicts itself`;
  return null;
}

// The collection floor, re-derived from the counts the runner recorded: a green suite that
// collected nothing (or that has failures) is a vacuous pass, not a gate.
function collectionContradiction(rec) {
  const c = rec.collected;
  if (!c || typeof c !== "object") return null;
  if (Number.isFinite(c.failing) && c.failing > 0)
    return `recorded ok:true over ${c.failing} failing test(s) — the record contradicts itself`;
  if (Number.isFinite(c.tests) && c.tests <= 0)
    return `recorded ok:true over ${c.tests} collected test(s) — a green exit over zero tests is a vacuous pass`;
  if (Number.isFinite(c.scripts) && c.scripts <= 0)
    return `recorded ok:true over ${c.scripts} collected test script(s) — the run executed nothing`;
  return null;
}

/**
 * What the turn-end gate owes for the active feature's executable checks: null when the feature has
 * no contract or the contract lists no required check (nothing owed), else
 * { feature, contractRevision, required: [check ids] }. An unreadable contract still owes the
 * section (fail closed: its revision is unknown, so no record can match it).
 */
export function featureChecksRequirement(root, featureId) {
  if (!featureId) return null;
  let c;
  try {
    c = readContract(root, featureId);
  } catch {
    return { feature: featureId, contractRevision: null, required: [] };
  }
  const required = (c?.checks ?? []).filter((k) => k.required !== false).map((k) => k.id);
  return required.length ? { feature: featureId, contractRevision: c.revision, required } : null;
}
