import { existsSync, readFileSync } from "node:fs";
import { designProvenanceVerdict } from "../scripts/design-provenance.mjs";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { gameDirRel, readConfig } from "../scripts/game-dir.mjs";
import { canonicalAssetRoot, ENGINE_ARTIFACTS } from "../scripts/materiality-engines.mjs";
import { absenceVerdict } from "../scripts/reference-absence.mjs";
import { sourceExtFor } from "../scripts/reference-engine-adapter.mjs";
import { requireStage, stageBlockReason } from "../scripts/reference-stage-order.mjs";
import { loadStateStrict } from "../scripts/scope-state.mjs";
import { isReferenceProject } from "../scripts/scope-state-reference.mjs";

// THE REFERENCE-LANE PRODUCTION GATE. Production may not start while a load-bearing
// coverage gap is unresolved. ASKING IS NOT ANSWERING: `requested` does not unlock it;
// only footage arriving (`supplied`) does, or an explicit recorded `scopeReduction`
// naming what the build is dropping.
//
// (The dimension fence lives at the intake stamp, in scope-state-reference.mjs: a
// 2.5D/3D reference is refused before any of this is reachable.)
//
// WHAT IT GATES, and this is the half the first version got wrong. It used to fire
// only on the CREATION of the first new game-code file. A project that applied a
// code template could then modify it extensively — which is the normal shape of this
// route — without the gate ever firing once. So it now covers:
//
//   - new AND existing game code (.gd/.tscn/.cs/.unity)
//   - art writes (.png/.jpg/.webp/.svg/.aseprite/.tres under an art/asset path)
//   - the design documents production would author from
//
// Still deliberately NOT gated: tests, harness internals, the reference working
// directory itself, and the absence list (you must be able to fix the thing the
// gate is asking for). Docs under `docs/` are gated because a brief that encodes an
// unsupported claim is exactly how an unanswerable question becomes a design
// decision — see the review's finding 5.

// Image extensions only — the engine SOURCE artifacts (.tres/.gdshader/.tscn/.cs/…) are classified
// as game code below via the adapter's `sourceExt`, not here.
const IMAGE_EXT = /\.(png|jpe?g|webp|svg|avif|gif|aseprite|ase|exr|ktx|psd|tga|bmp)$/i;
// A fail-closed net of the common visual-asset folder names, in ADDITION to the engine's ONE resolved
// asset root — so an image the builder drops outside the canonical root is still gated, never bypassed.
const ART_FOLDER = /(^|\/)(art|assets|sprites|textures|images|img|gfx|materials?|scenes\/ui)\//i;
const DOC_PATH = /(^|\/)docs\//i;
const ABSENCE_LIST = ".playdreams/var/reference/absence-list.json";

// Which class of production write is this, if any? "game code" is ENGINE-DEPENDENT and covers EVERY
// engine source artifact — code, scenes, resources, shaders — via the adapter's `sourceExt` (terra
// I3: `codeExt` alone let a `.gdshader`/`.tres` bypass the gate). Art is an image under the engine's
// ONE resolved asset root (`canonicalAssetRoot`) OR the common asset folders. `sourceExtFor(engine)`
// THROWS on an unknown engine — `decide` catches that and refuses as unverifiable rather than guessing.
export function writeClass(fp, { engine, gameDir = "." } = {}) {
  if (!fp) return null;
  // Never gated: the harness, tests, and the evidence tree the gate reads from.
  if (fp.startsWith(".playdreams/") || fp.includes("/.playdreams/")) return null;
  if (/(^|\/)tests?\//.test(fp)) return null;
  const norm = fp.replaceAll("\\", "/");
  const lower = norm.toLowerCase();
  if (sourceExtFor(engine).some((ext) => lower.endsWith(ext.toLowerCase()))) return "game code";
  if (IMAGE_EXT.test(norm)) {
    const spec = ENGINE_ARTIFACTS[engine];
    const artRoot = spec
      ? `${canonicalAssetRoot(spec, gameDir).replaceAll("\\", "/").replace(/\/+$/, "")}/`
      : null;
    if ((artRoot && norm.startsWith(artRoot)) || ART_FOLDER.test(norm)) return "art";
  }
  if (DOC_PATH.test(norm) && /\.md$/i.test(norm)) return "design document";
  return null;
}

function coverageReason(v) {
  return [
    "The absence list is a DELIVERABLE, not a note: the screen inventory, every question the footage",
    "cannot answer classified resolution / coverage / unfilmed / observability, and a coverage argument",
    "per element family.",
    "",
    ...v.problems.slice(0, 6).map((p) => `  - ${p}`),
    ...v.blockers.slice(0, 6).map((b) => `  - ${b}`),
    v.problems.length + v.blockers.length > 12 ? "  … and more" : null,
    "",
    `  1. Start one:  node .playdreams/scripts/reference-absence.mjs --template > ${ABSENCE_LIST}`,
    "  2. Fill it with the `reference-absence-list` skill (it says how each field is earned).",
    `  3. Check it:   node .playdreams/scripts/reference-absence.mjs --file ${ABSENCE_LIST}`,
    "",
    "A coverage gap is closed by NEW FOOTAGE and by nothing else. Building first is how the last run",
    "invented tray capacity, full-tray behaviour, the termination rules, the level layout and the combo",
    "window — five rules it never saw.",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

// The dependency bundle, injected for testing. `design` is the REAL implementation checkpoint: the
// design documents' provenance over the measurement ledger. A code/art write on a reference project
// with an untagged or unprovenanced brief now blocks (`design` unmet); a design-document write never
// consults it (D4 — the brief is authored and repaired there).
export const DEFAULT_CHECKS = {
  absence: absenceVerdict,
  design: (s) => designProvenanceVerdict({ root: ".", state: s }),
};

// UNVERIFIABLE, not fail-open. A reference project's production gate that cannot DECIDE — an
// unreadable ledger, an unknown engine, a validator that threw — refuses the write. Fail-open here
// would let a build proceed against unmet evidence, which is the whole failure this route exists to
// stop. The message names how to clear it.
const unverifiable = (fp, why) => ({
  block: true,
  reason: `UNVERIFIABLE (reference lane): refusing to write ${fp} — the gate could not decide: ${why}. A reference project's production gate never fails open; resolve the engine (/select-engine) or repair the evidence it names.`,
});

// Dependencies are injected for testing. Returns { block, reason? }.
export function decide(
  payload,
  getState = loadStateStrict,
  readList = defaultRead,
  // C1: the CONFIG engine only — NOT projectEngine, whose state fallback re-introduces the pre-seeded
  // Godot. An unsupported/absent config engine makes writeClass throw -> unverifiable.
  engineOf = () => readConfig(".")?.engine,
  checks = DEFAULT_CHECKS,
) {
  const fp = (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/");
  let s;
  try {
    s = getState();
  } catch (e) {
    // An unreadable ledger is NOT "no ledger" — the obligations are unknown, so refuse.
    return unverifiable(fp, `the scope ledger could not be read: ${e?.message ?? e}`);
  }
  if (!s) return { block: false }; // no ledger file => an ordinary repo, no obligations
  try {
    // THE LANE CHECK, on the ONE predicate every gate reads (the ledger stores mode under
    // project.mode). /new-game and existing-project onboarding are untouched.
    if (!isReferenceProject(s)) return { block: false };
    // C1: the engine GATE must be resolved before any reference production write — the pre-seeded
    // `{engineGate:"pending", engine:"godot"}` is not a chosen engine, and running a footage-derived
    // build as Godot without /select-engine is the exact fall-open this refuses.
    if (s.engine?.engineGate !== "resolved")
      return unverifiable(
        fp,
        `the engine gate is ${JSON.stringify(s.engine?.engineGate ?? null)}, not "resolved" — run /select-engine before any reference-lane production write`,
      );
    // CLASSIFY FIRST (D4). Each class owes exactly one precondition set. `engineOf`/`writeClass`
    // may throw (unknown engine) — caught below and refused as unverifiable.
    const klass = writeClass(fp, { engine: engineOf(s), gameDir: gameDirRel(readConfig(".")) });
    if (!klass) return { block: false };
    // THE ONE ORDERED STAGE DEFINITION (reference-stage-order.mjs) decides the sequence, so this gate
    // and the turn-end/route gates cannot disagree. The three stages this gate owns (intake, evidence,
    // design) are answered from the verdicts already IN HAND — computed EAGERLY here so a throwing
    // injected check (an unreadable list, a validator that throws) propagates to the unverifiable
    // catch below rather than falling open. A design document owes intake + evidence only (the brief
    // is authored and repaired here); code and art also owe design.
    const a = checks.absence(readList(), {
      footageObtainable: s.referenceIntake?.footageObtainable,
    });
    const ctx = {
      root: ".",
      state: s,
      injected: {
        intakeValidated: s.referenceIntake?.status === "validated",
        evidenceBlockers: a.productionMayStart ? [] : [coverageReason(a)],
        designVerdict: klass === "design document" ? { status: "pass" } : checks.design(s),
      },
    };
    const u = requireStage(klass === "design document" ? "evidence" : "design", ctx);
    if (u) return { block: true, reason: `${stageBlockReason(u)} (refusing to write ${klass})` };
    return { block: false };
  } catch (e) {
    // `s` is loaded, so this predicate cannot throw: an ordinary project keeps today's allow, and a
    // reference project's undecidable state refuses rather than falling open.
    if (!isReferenceProject(s)) return { block: false };
    return unverifiable(fp, e?.message ?? String(e));
  }
}

function defaultRead() {
  if (!existsSync(ABSENCE_LIST)) return null;
  try {
    return JSON.parse(readFileSync(ABSENCE_LIST, "utf8"));
  } catch {
    return null;
  }
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, logHookGateBlock, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = decide(payload);
  if (!d.block) process.exit(0);
  await logHookGateBlock(
    "reference-production",
    (payload?.tool_input?.file_path ?? "").replaceAll("\\", "/"),
  );
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
