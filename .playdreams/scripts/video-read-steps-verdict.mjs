// video-read-steps-verdict — the span-set refusal, and the four D4 sub-verdicts that only become
// answerable once S3's steps have run: the span-set decision, span resolution, the cited-extraction
// check, and the byte witness now that a sweep has produced frames to witness.
//
// WHY THE CONSULT LIVES BESIDE ITS VERDICT. D2c is one idea in two halves — ask `spanSetDecision`,
// then grade the answer — and splitting them is how the second half comes to be written against a
// remembered version of the first. The consult RECORDS; it never authorizes and it issues no token.
//
// WHAT THE REFUSAL PRODUCES IS A GAP ROW, NOT A GATE. `/read-video` gates nothing, so a refused
// span set becomes a `coverage` gap: what closes it is the user naming the spans, or footage that
// is one regime. The row is emitted here in `absence-list.json`'s own vocabulary
// (`reference-vocabulary.mjs`) so S5 can land it verbatim — a fifth gap language keyed on anything
// else would answer none of "can looking harder, filming, or neither close this".
import { existsSync, readFileSync } from "node:fs";

import { spanSetDecision } from "./footage-refusals.mjs";
import { selectSpans } from "./footage-spans.mjs";
import { listExtractions, verifyCitedVerdict } from "./footage-sweep.mjs";
import { frameDigestSample } from "./reference-corpus.mjs";
import { unverifiable, verdict } from "./verdict.mjs";
import { resolveCitation, witnessGrade } from "./video-read-citation.mjs";
import { containedPath, refuse } from "./video-read-primitives.mjs";

const readJson = (p) => {
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// ── D2c: consult the refusal, record its answer ──────────────────────────────

/** `footage-refusals.mjs:76`'s own refusal id, reused verbatim as the gap id so the join is exact. */
export const SPAN_SET_GAP_ID = "mixed-or-ambiguous-footage-requires-user-validated-spans";

export function spanSetGap(decision, spanCount) {
  return {
    id: SPAN_SET_GAP_ID,
    question: `Which of this clip's ${spanCount} candidate span(s) are ONE measurement basis? The camera classifier reports ${decision.regimes.length} regime(s) (${decision.regimes.join(", ")}), and a clip carrying a still menu, a scrolling gameplay stretch and a cut is not one basis — measuring across the seam produces a number nobody took.`,
    limitKind: "coverage",
    remedy:
      "The user names the span set (`video-read.mjs run --dir <read-dir> --select <span-ids>`), or supplies footage that holds one camera regime end to end.",
    disposition: "open",
    loadBearing: true,
    source: "footage-refusals.spanSetDecision",
  };
}

/**
 * Ask `spanSetDecision` and write its answer onto the record. Mutates `rec.spanSet`; returns the
 * lines the run prints. FAILS CLOSED by construction: with no `camera.json` the classifications map
 * is empty, every span reads `unknown`, and the decision refuses.
 */
export function consultSpanSet(readRoot, rec, { selectedIds = null } = {}) {
  const analysis = readJson(containedPath(readRoot, "analysis.json"));
  const camera = readJson(containedPath(readRoot, "camera.json"));
  const spans = Array.isArray(analysis?.spans) ? analysis.spans : [];
  // An unknown selected id is refused HERE rather than silently narrowing the set to nothing:
  // `spanSetDecision` filters the selection against the spans and a typo would arrive as the
  // clip-level refusal, which is a true statement about the wrong thing.
  if (selectedIds) {
    const sel = selectSpans(spans, selectedIds);
    if (!sel.ok) refuse(sel.errors.join(" | "));
  }
  const d = spanSetDecision({ spans, classifications: camera ?? {}, selectedIds });
  rec.spanSet = {
    decidedAtUtc: new Date().toISOString(),
    classified: camera !== null,
    spanCount: spans.length,
    selectedIds,
    selectionRequired: d.selectionRequired,
    regimes: d.regimes,
    ok: d.ok,
    refusal: d.refusal ?? null,
    reason: d.reason,
    selected: d.selected ?? null,
    // Recorded, not applied: `absence-list.json` is authored by the skill (S5), and the row is
    // carried here so it lands verbatim rather than being re-derived from a remembered refusal.
    gap: d.ok ? null : spanSetGap(d, spans.length),
  };
  return [
    `span set: ${d.ok ? "ACCEPTED" : `REFUSED (${d.refusal})`} — ${d.reason}`,
    `  regimes: ${d.regimes.join(", ")} over ${spans.length} candidate span(s); the classifier is EXPERIMENTAL and unbenchmarked, and feeds this refusal ONLY — never a measurement`,
    ...(d.ok ? [] : [`  recorded as a coverage gap: ${SPAN_SET_GAP_ID}`]),
  ];
}

// ── the D4 parts ─────────────────────────────────────────────────────────────

const named = (v) => typeof v === "string" && v.trim() !== "";

/**
 * pass          selection not required, or a user-validated set is recorded
 * unverifiable  no camera classification yet, or refused with nothing standing on a span
 * fail          refused AND a measurement stands on one of the affected spans
 *
 * The refusal is CLIP-LEVEL — `spanSetDecision` answers for the whole clip — so while it stands,
 * every span is affected, and a record standing on one is a number taken across a seam.
 */
export function spanSetPart(rec, measurementsDoc) {
  const unit = "span set(s)";
  const s = rec?.spanSet;
  if (!s)
    return unverifiable(
      "the span-set refusal has never been consulted for this read — run `video-read.mjs run --dir <read-dir>`; a refusal nobody asked is not a refusal",
      { of: 0, unit },
    );
  if (!s.classified)
    return unverifiable(
      "no camera classification exists yet, so the span set cannot be decided — the classifier must run and be consulted BEFORE any measurement stands on a span",
      { of: 0, unit },
    );
  if (s.ok) return verdict({ status: "pass", checked: 1, of: 1, unit, detail: s.reason });
  const standing = (measurementsDoc?.measurements ?? []).filter((m) =>
    named(m?.enumeration?.spanRef),
  );
  if (standing.length)
    return verdict({
      status: "fail",
      checked: 0,
      of: 1,
      unit,
      detail: `${standing.length} measurement(s) stand on a span (${standing.map((m) => `${m.id}->${m.enumeration.spanRef}`).join(", ")}) while the span set is REFUSED (${s.refusal}): ${s.reason}`,
    });
  return unverifiable(`${s.refusal}: ${s.reason}`, { of: 1, unit });
}

/**
 * Every registered span's `extraction` is a key of THIS read's registry and both of its bounds
 * resolve. `spanProblems` (`reference-spans.mjs:71-129`) checks shape and readability only; this is
 * what makes "the span registry resolves" a measured statement rather than a well-formed one.
 */
export function spanResolutionPart(spansDoc, opts = {}) {
  const unit = "span bound(s)";
  const list = Array.isArray(spansDoc?.spans) ? spansDoc.spans : [];
  if (!list.length)
    return unverifiable(
      "no span is registered in this read, so no span bound was resolved against the extraction manifest",
      { of: 0, unit },
    );
  const extractions = listExtractions(opts.registryPath);
  const bad = [];
  const soft = [];
  let ok = 0;
  for (const s of list) {
    const where = `spans[${s?.id ?? "?"}]`;
    if (!extractions?.[s?.extraction]) {
      bad.push(
        `${where}: extraction ${JSON.stringify(s?.extraction ?? null)} is not a key of this read's registry — the window names a frame set nobody stamped`,
      );
      continue;
    }
    for (const end of ["fromFrame", "toFrame"]) {
      const r = resolveCitation(
        { clip: s.clip, frame: s[end], extraction: s.extraction, fps: s.fps },
        { ...opts, extractions },
      );
      if (r.grade === "pass") ok++;
      else (r.grade === "fail" ? bad : soft).push(`${where}.${end}: ${r.reason ?? r.refusal}`);
    }
  }
  const of = list.length * 2;
  if (bad.length) return verdict({ status: "fail", checked: ok, of, unit, detail: bad.join("; ") });
  if (soft.length) return unverifiable(soft.join("; "), { checked: ok, of, unit });
  return verdict({ status: "pass", checked: ok, of, unit });
}

/** The extractions the ledger's citations actually REST ON, re-verified against source sha256 and
 *  frame count. A ledger citing none is `unverifiable` — an unasked question, never a clean bill. */
export function citedExtractionsPart(measurementsPath, registryPath) {
  return verifyCitedVerdict(measurementsPath, { registryPath });
}

/**
 * The SECOND channel over the frame set (D12). "Do not believe a filename": a re-encode, a
 * truncated copy, a half-finished ffmpeg run and a swapped sweep all leave a directory whose file
 * COUNT is perfect, and only the bytes tell them apart.
 *
 * The first validate that finds frames RECORDS the witness and still grades `unverifiable` — a
 * witness has one reading until it has two, and grading the recording itself a pass would make the
 * second channel agree with itself on first sight. Mutates `rec.frameDigests`; the caller persists
 * the record BEFORE it takes the basis hash, or the recorded validation is stale the moment it is
 * written.
 */
export function witnessPart(rec, registryPath, opts = {}) {
  const unit = "witnessed frame(s)";
  const name = rec?.grids?.sweep?.extraction;
  if (!name)
    return unverifiable(
      "no sweep has run for this read, so there is no frame set to witness — the bytes of a corpus that does not exist cannot be compared",
      { of: 0, unit },
    );
  const m = listExtractions(registryPath)?.[name];
  if (!m)
    return verdict({
      status: "fail",
      checked: 0,
      of: null,
      unit,
      detail: `the recorded sweep grid names extraction "${name}", which is not in this read's registry (${registryPath}) — the record and the registry disagree about what was produced`,
    });
  const recorded = rec.frameDigests;
  if (!Array.isArray(recorded?.frames) || !recorded.frames.length) {
    const sample = frameDigestSample(m, m.outDir, opts);
    if (!sample.frames.length)
      return unverifiable(
        `none of the ${sample.n} sampled frame(s) of "${name}" could be read under ${m.outDir} — there are no bytes to witness`,
        { of: sample.n, unit },
      );
    rec.frameDigests = sample;
    return unverifiable(
      `${sample.frames.length} frame(s) of "${name}" were witnessed for the FIRST time on this run and recorded — compared against nothing yet, which is not a pass`,
      { of: sample.frames.length, unit },
    );
  }
  const g = witnessGrade(m, m.outDir, recorded, opts);
  const of = recorded.frames.length;
  if (g.grade === "pass") return verdict({ status: "pass", checked: of, of, unit });
  if (g.grade === "fail")
    return verdict({ status: "fail", checked: 0, of, unit, detail: g.reason });
  return unverifiable(g.reason, { of, unit });
}
