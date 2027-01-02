// Reference-game intake state — the ledger half of the THIRD way to start a game
// (name + developer + reference links + a gameplay video). Split out of
// scope-state.mjs the same way scope-state-report.mjs was: the transitions live
// here, the ledger shape and the CLI stay there.
//
// The stamp is a GATE IN CODE, not a prompt. `validated` is refused unless a
// title exists, the user actually selected footage spans, and the capability
// matrix has no load-bearing unknown. That is the §8 rule made structural: an
// agent cannot narrate its way past an unknown, because the stamp throws.
import { assertNoBlocking, CapabilityError, evaluateMatrix } from "./capability-matrix.mjs";
import { GateError } from "./scope-state.mjs";
// The CLIP CORPUS (multi-clip footage) lives in its own module, same A3-style split and same safe
// cycle as scope-state-report.mjs: the bindings are used inside function bodies only.
import {
  addReferenceClip,
  CLIP_ID_RE,
  clipFromExtractionManifest,
  integrityWitness,
  migrateReferenceClips,
  normalizeClip,
  referenceClip,
  referenceClipSpans,
  referenceClips,
  referenceCorpusProblems,
  stampReferenceClipSpans,
} from "./scope-state-clips.mjs";

export {
  addReferenceClip,
  CLIP_ID_RE,
  clipFromExtractionManifest,
  integrityWitness,
  migrateReferenceClips,
  normalizeClip,
  referenceClip,
  referenceClipSpans,
  referenceClips,
  referenceCorpusProblems,
  stampReferenceClipSpans,
};

// none         — this project did not start from a reference game
// in-progress   — intake running: title chosen, footage being segmented
// validated     — the decision-ready intake report exists and nothing load-bearing is unknown
// refused       — intake stopped on a refusal (mixed footage with no validated spans,
//                 an ambiguous store identity the user did not resolve, a blocking matrix)
export const REFERENCE_INTAKE_STATUSES = ["none", "in-progress", "validated", "refused"];

// 3D IS NOT REFUSED. This method was built and proved on one 2D tile game, and an earlier
// version threw here on a 2.5D/3D answer. That fence made the workflow useless for the next
// real target, so it is gone: the dimension is RECORDED, the route is marked `unvalidated`,
// and every check calibrated on the 2D corpus reports UNVERIFIED rather than PASS. The
// honest position is "you may run this, and here is exactly what it cannot judge" — not
// "you may not run this".
//
// The calibration status itself lives in reference-vocabulary.mjs (`routeCalibration`) so
// the route result, the ledger and the intake all read one definition.

export function initialReferenceIntake() {
  return {
    status: "none",
    title: null,
    developer: null,
    storeIdentity: null,
    referenceLinks: [],
    // `video` is the ONE-CLIP field this route shipped with. It is kept forever: a pre-clips reader
    // must never be handed null where it has always found a path. `clips` is the corpus (see
    // scope-state-clips.mjs) and `video` back-fills from clips[0] the moment one is added.
    video: null,
    clips: [],
    spans: [],
    matrix: null,
    refusal: null,
    decidedAt: null,
  };
}

export function referenceIntakeStatus(s) {
  return s?.referenceIntake?.status ?? "none";
}

// The ONE predicate every route gate reads. initState stores the intake mode under
// `project.mode`, but the two route gates (and their tests) read a top-level `s.mode` —
// so on a ledger the route actually WROTE, both gates were inert. Every gate reads this
// instead: it accepts the shape initState writes (`project.mode`), the legacy top-level
// spelling the hook tests hand it (`s.mode`), and any stamped intake. The route's init
// passes `mode:"reference"` on every run, so the shape survives re-runs by construction —
// no extra ledger field needed.
export function isReferenceProject(s) {
  if (!s) return false;
  return (
    s.project?.mode === "reference" || s.mode === "reference" || referenceIntakeStatus(s) !== "none"
  );
}

export const referenceProjectLine = (s) => (isReferenceProject(s) ? " | ref-route" : "");

export function referenceIntakeValidated(s) {
  return referenceIntakeStatus(s) === "validated";
}

// Pure transition. `opts.matrix` is the capability matrix OBJECT (the CLI reads
// the file); `opts.spans` are the span ids the USER validated.
export function stampReferenceIntake(s, opts = {}, now = () => new Date().toISOString()) {
  const { status, title, developer, storeIdentity, referenceLinks, video, spans, matrix, refusal } =
    opts;
  if (!REFERENCE_INTAKE_STATUSES.includes(status))
    throw new GateError(
      `Unknown reference-intake status: ${status} (allowed: ${REFERENCE_INTAKE_STATUSES.join(", ")})`,
    );
  if (status === "refused" && !refusal)
    throw new GateError(
      "reference-intake 'refused' requires a refusal reason (what was refused, and why).",
    );
  // The span set `validated` is judged against. A MULTI-CLIP project stamps its spans per clip
  // (stampReferenceClipSpans), so requiring them to be re-passed here would make the corpus-aware
  // path harder than the single-video one it replaces — and the whole defect being fixed is a ledger
  // that under-describes multi-clip work. A single-video project passes `--spans` exactly as before.
  const effectiveSpans = Array.isArray(spans) && spans.length ? spans : referenceClipSpans(s);
  if (status === "validated") {
    if (!title) throw new GateError("reference-intake 'validated' requires the reference title.");
    if (!Array.isArray(effectiveSpans) || effectiveSpans.length === 0)
      throw new GateError(
        "reference-intake 'validated' requires at least one USER-VALIDATED footage span — per-span classification is the contract, and an empty span set is a refusal, not an intake.",
      );
    if (!matrix)
      throw new GateError(
        "reference-intake 'validated' requires the capability matrix (run capability-matrix.mjs first).",
      );
    assertNoBlocking(matrix); // throws CapabilityError naming every load-bearing unknown
  }
  const ts = now();
  const next = structuredClone(s);
  const cur = next.referenceIntake ?? initialReferenceIntake();
  next.referenceIntake = {
    ...cur,
    status,
    title: title ?? cur.title,
    developer: developer ?? cur.developer,
    storeIdentity: storeIdentity ?? cur.storeIdentity,
    referenceLinks: referenceLinks ?? cur.referenceLinks ?? [],
    video: video ?? cur.video,
    clips: Array.isArray(cur.clips) ? cur.clips : [],
    spans: effectiveSpans.length ? effectiveSpans : (cur.spans ?? []),
    matrix: matrix ? summarizeMatrix(matrix, ts) : cur.matrix,
    refusal: status === "refused" ? refusal : null,
    decidedAt: ts,
  };
  next.updatedAt = ts;
  return next;
}

// The ledger keeps a VERDICT, not a copy of the matrix — the matrix itself lives
// in .playdreams/var/reference/capability-matrix.json and is the source of truth.
function summarizeMatrix(matrix, recordedAt) {
  const v = evaluateMatrix(matrix);
  return {
    ok: v.ok,
    completeness: v.completeness,
    mayClaimComplete: v.mayClaimComplete,
    blocking: v.blocking,
    carriedCount: v.carried.length,
    counts: v.counts,
    recordedAt,
  };
}

// One-line summary for the session banner / /game-status panel. Absent reads as "not
// a reference-started project" and prints nothing.
export function referenceIntakeLine(s) {
  const r = s?.referenceIntake;
  if (!r || r.status === "none") return "";
  const m = r.matrix ? ` matrix=${r.matrix.completeness}` : "";
  const sp = r.spans?.length ? ` spans=${r.spans.length}` : "";
  // The corpus size is printed whenever there is more than one clip: a seven-clip project that
  // printed nothing about its corpus is how the single-`video` ledger stayed invisible for a
  // project's whole life. One clip stays silent — that is the unremarkable case.
  const n = referenceClips(s).length;
  const cl = n > 1 ? ` clips=${n}` : "";
  return ` | ref=${r.status}${r.title ? `:${r.title}` : ""}${cl}${sp}${m}`;
}

export { CapabilityError };
