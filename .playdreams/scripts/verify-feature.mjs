import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { pathToFileURL } from "node:url";
import { judgePngFile } from "./pixel-verdict.mjs";
import { idleVerdict } from "./player-driven.mjs";
import { decodePng } from "./png-codec.mjs";
// The per-section CHECKS table, the owed sections and the re-derivation helpers live in their own
// module (300-line cap).
import { CHECKS, FOOTAGE_REQUIRED, requiredSections } from "./verify-feature-checks.mjs";

// Deterministic answer to "is this visible feature actually verified?" — the
// turn-end check behind the manual's validate/boot-smoke/capture requirement.
// featureVerdict is PURE (takes already-read artifact objects + an injectable PNG judge);
// readArtifacts does the injectable I/O. A docs-only turn (no feature claimed) short-circuits.
//
// The three records are TOOL-AUTHORED by the runners (feature-verify-record.mjs), never
// hand-typed. This core adds the three checks that make that record hard to fake:
//   1. FRESHNESS  — each section must carry the ACTIVE feature's id and have run AFTER the
//      current verify epoch (feature.startedAt, re-stamped on every reviewed->fixed), so a
//      record left over from a prior feature — or from before the latest fix — cannot pass.
//   2. CAPTURE RE-JUDGE — the recorded PNG is re-decoded and re-judged here; a path that now
//      points at a blank/missing/undecodable frame fails (the old check was presence-only).
//   3. PROGRESSION FLOOR (G5) — a Godot smoke record carrying `progress.stateDelta !== true`
//      is a HOLLOW smoke (it walked nothing) and is refused, however green its ok flag looks.
// Every check FAILS CLOSED: an absent/unreadable artifact is "not verified", never a pass.
//
// RE-JUDGING IS THE NORM, AND THE BASIS IS ALWAYS STATED. Every section used to be trusted as
// written except `capture`, so any runner pointed at synthetic inputs could author a green
// record and no gate would look again. Each check now declares HOW its verdict was reached,
// and the verdict carries the map:
//   "re-judged"  — the recorded EVIDENCE ARTIFACT was re-read from disk and re-decided here
//                  (capture's PNG; playerDriven's frame burst).
//   "re-derived" — no external artifact is recorded, but the record's own numbers must agree
//                  with its own verdict, so an `ok:true` contradicted by its own fields fails
//                  (smoke/tests exit+error counts; artWired's slot arithmetic).
//   "as-written" — nothing to re-read and nothing to cross-check. Trusted, but SAID SO: it is
//                  listed in `verdict.trusted` and never silently equal to a re-judged pass.
export { FOOTAGE_REQUIRED };

// Pure: null when the record belongs to the current feature+epoch, else the reason it doesn't.
// Absent constraints (no scopeFeatureId / no featureStartedAt — e.g. a project that predates
// the freshness stamp) read as "no constraint", so existing projects are never trapped.
export function freshnessProblem(rec, { scopeFeatureId = null, featureStartedAt = null } = {}) {
  if (scopeFeatureId && rec.featureId !== scopeFeatureId)
    return `recorded for feature ${rec.featureId ?? "none"}, not the active ${scopeFeatureId} — stale record; re-run the gate`;
  if (featureStartedAt) {
    const started = Date.parse(featureStartedAt);
    const ran = Date.parse(rec.ranAt ?? "");
    if (!Number.isFinite(ran))
      return `no ranAt stamp — cannot prove it ran for the current feature; re-run the gate`;
    if (Number.isFinite(started) && ran < started)
      return `ran at ${rec.ranAt}, before the current verify epoch (${featureStartedAt}) — the code changed since; re-run the gate`;
  }
  return null;
}

// Default frame re-judge for the playerDriven burst: re-decode the recorded PNGs and re-run
// the SAME idle verdict the runner ran. Injectable so tests need no real PNG encoder.
export function judgeFramesFile(pngPaths, { readFileFn = (p) => nodeFs.readFileSync(p) } = {}) {
  try {
    const frames = pngPaths.map((p) => decodePng(readFileFn(p)));
    const v = idleVerdict(frames);
    return { ...v, ok: v.verdict === "player-driven" };
  } catch (e) {
    return { ok: false, verdict: "unjudgeable", reason: `cannot re-read the frames: ${e.message}` };
  }
}

export function featureVerdict(a = {}, opts = {}) {
  const {
    judgeFn = judgePngFile,
    framesJudgeFn = judgeFramesFile,
    scopeFeatureId = null,
    featureStartedAt = null,
    requireFootageGates = false,
    featureChecks = null, // verify-feature-checks.mjs featureChecksRequirement (null = not owed)
  } = opts;
  if (a.featureClaimed === false) {
    return {
      ok: true,
      missing: [],
      details: [],
      basis: {},
      trusted: [],
      reason: "no visible feature claimed this turn",
    };
  }
  const missing = [];
  const details = [];
  const basis = {};
  const required = requiredSections(requireFootageGates, featureChecks);
  for (const k of required) {
    const rec = a[k];
    if (!rec || typeof rec !== "object") {
      missing.push(k);
      basis[k] = "absent";
      details.push(`${k}: no record — the runner never wrote one (records are tool-authored)`);
      continue;
    }
    const stale = freshnessProblem(rec, { scopeFeatureId, featureStartedAt });
    const res = stale
      ? { why: stale, basis: "re-derived" }
      : CHECKS[k](rec, { judgeFn, framesJudgeFn, smoke: a.smoke, featureChecks });
    basis[k] = res.basis;
    if (res.why) {
      missing.push(k);
      details.push(`${k}: ${res.why}`);
    }
  }
  // Sections whose pass was taken on trust rather than re-decided. Named explicitly so a
  // trusted pass is never read as equivalent to a re-judged one.
  const trusted = Object.entries(basis)
    .filter(([k, b]) => b === "as-written" && !missing.includes(k))
    .map(([k]) => k);
  return {
    ok: missing.length === 0,
    missing,
    details,
    basis,
    trusted,
    reason: missing.length
      ? `missing or failed: ${missing.join(", ")} — ${details.join("; ")}`
      : `all required artifacts present${trusted.length ? ` (trusted as written, not re-judged: ${trusted.join(", ")})` : ""}`,
  };
}

export function readArtifacts({
  smokePath,
  capturePath,
  tests = null,
  existsFn = nodeFs.existsSync,
  readFileFn = (p) => nodeFs.readFileSync(p, "utf8"),
} = {}) {
  const readJson = (p) => {
    try {
      return p && existsFn(p) ? JSON.parse(readFileFn(p)) : null;
    } catch {
      return null;
    }
  };
  return {
    smoke: readJson(smokePath),
    tests,
    capture: capturePath && existsFn(capturePath) ? { pngPath: capturePath } : null,
  };
}

// CLI: node verify-feature.mjs --smoke <path.json> --capture <png> [--tests-ok] [--no-feature]
// Prints the verdict JSON; exits 0 (ok) / 1 (missing) for scripting.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? (argv[i + 1] ?? true) : undefined;
  };
  const verdict = argv.includes("--no-feature")
    ? featureVerdict({ featureClaimed: false })
    : featureVerdict(
        readArtifacts({
          smokePath: flag("smoke"),
          capturePath: flag("capture"),
          tests: argv.includes("--tests-ok") ? { ok: true } : null,
        }),
      );
  console.log(JSON.stringify(verdict));
  process.exit(verdict.ok ? 0 : 1);
}
