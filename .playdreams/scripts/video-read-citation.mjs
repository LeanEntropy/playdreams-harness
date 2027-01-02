// video-read-citation — the citation resolver for a `/read-video` record (design D5).
//
// WHAT THIS IS NOT. It is not a second citation parser, not a second existence check and not a
// second corpus layer. `reference-corpus.mjs` already resolves `clip-01:870` to a real file across
// durable-first roots and grades the sweep; `reference-measurements.mjs` already says what a
// four-part citation must carry; `footage-sweep.mjs` already derives the one legal frame filename.
// All of that is IMPORTED. This module exists for the five things none of them check, each of which
// is a way for a citation to read as exact and name the wrong image:
//
//   1. the ledger carries a four-part citation OBJECT; `resolveFrame` takes a STRING, so the
//      object's completeness (and the numeric `fps` that keeps the frame arithmetic switched on)
//      is checked first;
//   2. `manifest.fpsExtraction === citation.fps` EXACTLY — `resolveFrame` never looks at fps, so a
//      citation naming the wrong extraction rate of the same clip resolves today;
//   3. membership of the manifest's recorded `frames[]`, NOT a `1..frameCount` bounds check — a
//      span sweep leaves interior gaps a bounds check accepts;
//   4. a cited FILENAME must equal the derived one exactly — a filename that differs names another
//      extraction's file even when the integer happens to match;
//   5. a declared `tS` must agree with the manifest's own entry to within one frame interval — a
//      record whose two halves came from different runs disagrees here and nowhere else.
//
// AND THE RULE UNDER ALL FIVE, inherited verbatim from `reference-corpus.mjs:19-26`: DO NOT BELIEVE
// A FILENAME. A re-encode, a truncated copy, a half-finished ffmpeg run and a swapped sweep all
// leave a directory whose file COUNT is perfect. So `existsSync` alone never grades a `pass`: the
// sweep state is carried through, a hit from a session scratchpad or from a root outside the read
// directory is `unverifiable` rather than a pass, and the byte witness (`frameDigestSample` /
// `digestVerdict`) is the second channel over the frame set.
import path from "node:path";

import { extractionSlug, frameFileName, listExtractions } from "./footage-sweep.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import {
  digestVerdict,
  frameDigestSample,
  resolveFrame,
  SWEEP_STATES,
  sweepStatus,
} from "./reference-corpus.mjs";
import { citationProblems } from "./reference-measurements.mjs";
import { frameIndex } from "./reference-vocabulary.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

/**
 * How a resolved sweep state grades. `present` is the ONLY pass, and it still has to survive the
 * root-containment check below it.
 *
 * Frozen and asserted exhaustive at import: a new state added to `reference-corpus.mjs` must be
 * graded DELIBERATELY here rather than falling through to whatever the lookup happens to return.
 */
export const GRADE_BY_SWEEP = Object.freeze({
  present: "pass",
  volatile: "unverifiable",
  partial: "fail",
  regenerable: "unverifiable",
  unresolvable: "fail",
});
for (const s of SWEEP_STATES)
  if (!GRADE_BY_SWEEP[s])
    throw new Error(
      `[video-read-citation] sweep state "${s}" has no grade — a new resolution state must be graded here, not defaulted`,
    );

/** How a byte-witness state grades. `unrecorded` is NEVER a pass: bytes nobody witnessed. */
export const GRADE_BY_DIGEST = Object.freeze({
  match: "pass",
  unrecorded: "unverifiable",
  mismatch: "fail",
});

const refuse = (refusal, reason, extra = {}) => ({
  ok: false,
  grade: "fail",
  refusal,
  reason,
  ...extra,
});

/** Lexical containment, NFC-normalized. Injectable via `opts.contains` so S2's realpath-based
 * `containedPath` can be substituted without editing this module. */
function underRoot(root, p) {
  if (!root) return false;
  const rel = path.relative(
    path.resolve(String(root)).normalize("NFC"),
    path.resolve(String(p)).normalize("NFC"),
  );
  return !escapesDir(rel);
}

/** A cited `frame` that claims to be a FILE rather than an index. */
const looksLikeFilename = (f) => typeof f === "string" && (/\.png$/i.test(f) || f.includes("__"));

/**
 * Resolve ONE four-part citation object against a read's own extraction registry.
 *
 * @returns {{ok:true, grade:string, file:string, absPath:string, tS:number|null, sweep:string,
 *            volatile:boolean, root:string, reason?:string}
 *          |{ok:false, grade:string, refusal:string, reason:string, sweep?:string}}
 */
export function resolveCitation(citation, opts = {}) {
  // `exists` and `listDir` are NOT destructured: they travel in `opts` to `resolveFrame` and
  // `sweepStatus`, which apply their own defaults. One default, in one place.
  const { registryPath, readRoot, contains = underRoot } = opts;
  const extractions = opts.extractions ?? listExtractions(registryPath);

  // 1. completeness of the OBJECT, including the numeric fps every downstream recompute is gated on
  const problems = citationProblems(citation, "citation");
  if (problems.length) return refuse("citation-incomplete", problems.join(" | "));

  // 2. the named extraction, and the fps it actually ran at
  const m = extractions?.[citation.extraction];
  if (!m)
    return refuse(
      "unknown-extraction",
      `extraction "${citation.extraction}" is not in this read's registry (${registryPath ?? "supplied extractions"}) — a citation naming an extraction nobody stamped is a name for something that was never produced`,
    );
  if (m.clipId !== citation.clip)
    return refuse(
      "clip-mismatch",
      `citation names clip "${citation.clip}" but extraction "${citation.extraction}" was taken from "${m.clipId}" — frame indices are not comparable across clips`,
    );
  if (m.fpsExtraction !== citation.fps)
    return refuse(
      "fps-mismatch",
      `citation.fps ${citation.fps} is not extraction "${citation.extraction}"'s fpsExtraction ${m.fpsExtraction} — same clip, different sampling, so the same f_#### names a different instant. Exact equality is required; both are round3 numbers produced by resolveFps.`,
    );

  // 3. MEMBERSHIP of the frames actually written, not a 1..frameCount bounds check
  const n = frameIndex(citation.frame);
  if (n === null)
    return refuse(
      "frame-unreadable",
      `citation.frame ${JSON.stringify(citation.frame)} carries no readable frame index`,
    );
  const entry = (Array.isArray(m.frames) ? m.frames : []).find((f) => f?.frame === n);
  if (!entry)
    return refuse(
      "frame-not-extracted",
      `frame ${n} is not in extraction "${citation.extraction}"'s recorded frames[] (${m.frameCount ?? 0} written) — a SPAN sweep leaves interior gaps, so being inside 1..frameCount proves nothing about this frame having been extracted`,
      { sweep: sweepStatus(m, opts).state },
    );

  // 4. a cited filename must be THE derived filename, exactly
  const derived = frameFileName({
    clipId: m.clipId,
    slug: extractionSlug({ widthLabel: m.widthLabel, fps: m.fpsExtraction }),
    frame: n,
  });
  if (looksLikeFilename(citation.frame) && citation.frame !== derived)
    return refuse(
      "frame-filename-mismatch",
      `citation.frame "${citation.frame}" is not this extraction's filename for frame ${n} ("${derived}") — the index matching does not make it the same file, it makes it another extraction's file with a matching number`,
    );

  // 5. a declared timestamp must agree with the manifest's own, within one frame interval
  if (citation.tS !== undefined && citation.tS !== null) {
    const tol = 1 / m.fpsExtraction;
    if (!Number.isFinite(citation.tS) || Math.abs(citation.tS - entry.tS) > tol + 1e-9)
      return refuse(
        "timestamp-disagreement",
        `citation.tS ${JSON.stringify(citation.tS)} disagrees with the manifest's tS ${entry.tS} for frame ${n} by more than one frame interval (${tol.toFixed(6)}s) — a record whose declared instant and whose cited frame came from different runs`,
      );
  }

  // Now, and only now, ask the shipped resolver where the file IS. Single-manifest map so the
  // answer is about the extraction the citation NAMED — `resolveFrame` keys by clipId alone and
  // two extractions of one clip would otherwise let the last-registered one answer.
  const r = resolveFrame(`${m.clipId}:${n}`, { [citation.extraction]: m }, opts);
  const status = sweepStatus(m, opts);
  if (!r.ok) {
    const grade = GRADE_BY_SWEEP[status.state] ?? "fail";
    return {
      ok: false,
      grade,
      refusal: "frame-missing",
      sweep: status.state,
      reason: `${r.reason}${r.restore ? ` Restore: ${r.restore}` : ""}`,
    };
  }

  const root = path.dirname(r.path);
  const base = {
    ok: true,
    file: r.file,
    absPath: r.path,
    tS: entry.tS ?? null,
    sweep: status.state,
    volatile: !!r.volatile,
    root,
  };
  if (r.volatile)
    return {
      ...base,
      grade: "unverifiable",
      reason: `${r.file} resolves ONLY from ${root}, a root that dies with the session — the citation reads as fine today and is gone the day it is cited. ${status.reason}`,
    };
  if (!contains(readRoot, root))
    return {
      ...base,
      grade: "unverifiable",
      reason: `${r.file} resolved from ${root}, which is OUTSIDE this read's directory (${readRoot ?? "no readRoot supplied"}) — resolveFrame probes the reference corpus's sweeps unconditionally, so a clip-id collision answers a citation with another game's frames`,
    };
  const graded = GRADE_BY_SWEEP[status.state] ?? "fail";
  return graded === "pass"
    ? { ...base, grade: "pass" }
    : { ...base, grade: graded, reason: status.reason };
}

/**
 * Re-check a recorded byte witness. `frameDigestSample` re-hashes the deterministic sample and
 * `digestVerdict` compares; this only maps the three states onto the gate grades, and the mapping
 * is the whole point: `unrecorded` is not a pass.
 */
export function witnessGrade(manifest, root, recorded, opts = {}) {
  const observed = frameDigestSample(manifest, root, opts);
  const v = digestVerdict(recorded, observed);
  return {
    grade: GRADE_BY_DIGEST[v.state] ?? "fail",
    state: v.state,
    reason: v.reason,
    observed,
    verdict: v,
  };
}

/** Every citation a read's two ledgers make, flattened to one addressable list. */
export function citationRows(measurementsDoc, spansDoc) {
  const rows = [];
  for (const rec of measurementsDoc?.measurements ?? [])
    rows.push({ where: `measurements[${rec?.id ?? "?"}]`, citation: rec?.citation });
  for (const s of spansDoc?.spans ?? [])
    for (const end of ["fromFrame", "toFrame"])
      rows.push({
        where: `spans[${s?.id ?? "?"}].${end}`,
        citation: { clip: s?.clip, frame: s?.[end], extraction: s?.extraction, fps: s?.fps },
      });
  return rows;
}

/**
 * The read's citation verdict. `checked` counts citations that resolved from a DURABLE root the
 * read owns; `of` counts citations present. A ledger that cites nothing is `unverifiable` — it has
 * not passed, it has not been run.
 */
export function citationsVerdict(measurementsDoc, spansDoc, opts = {}) {
  const rows = citationRows(measurementsDoc, spansDoc);
  const unit = "citation(s)";
  if (!rows.length)
    return unverifiable(
      "no citations are present in this read's measurements or spans — a resolver that found nothing to resolve has resolved nothing",
      { of: 0, unit },
    );
  const results = rows.map((r) => ({ ...r, result: resolveCitation(r.citation, opts) }));
  const passed = results.filter((r) => r.result.grade === "pass");
  const failed = results.filter((r) => r.result.grade === "fail");
  const unknown = results.filter((r) => r.result.grade === "unverifiable");
  const say = (list) =>
    list
      .map((r) => `${r.where}: ${r.result.refusal ?? r.result.sweep}: ${r.result.reason}`)
      .join("; ");

  if (failed.length)
    return verdict({
      status: "fail",
      checked: passed.length,
      of: rows.length,
      unit,
      detail: say(failed),
    });
  if (unknown.length)
    return verdict({
      status: "unverifiable",
      checked: passed.length,
      of: rows.length,
      unit,
      reason: say(unknown),
    });
  return verdict({ status: "pass", checked: passed.length, of: rows.length, unit });
}

export { underRoot };
