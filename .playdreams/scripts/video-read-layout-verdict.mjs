// video-read-layout-verdict — the three D4 sub-verdicts that only become answerable once the two
// layout runs exist: comparability (D6b steps 1 and 6), the grid join (D6a), and the two-scale count
// rule (D6b steps 2-5). S4's fourth part, screen identity (D10a), is the one that decodes an image
// and lives in `video-read-screen-verdict.mjs`.
//
// THIS IS WHERE A NUMBER BECOMES BELIEVABLE RATHER THAN MERELY PRODUCED, so the grading rule is
// stated once and applied without exception: on a load-bearing count, TWO SCALES AGREEING IS THE
// PASS AND DISAGREEMENT IS A FAIL. It is not a tie-break and the finer measurement does not win.
// The disagreement IS the finding — it says the count sits at the instrument's resolution limit and
// needs a closer clip — and it becomes a `resolution` gap. One scale only is `unverifiable`: one
// measurement of a count is not a count.
//
// AND THE TWO VACUOUS CASES ARE THE ONE PLACE THIS FILE DEPARTS FROM "nothing to check grades
// `unverifiable`". Both of these parts grade a SUB-KIND of record — a load-bearing count, a record
// standing on a layout box — and a read may legitimately carry none of either: a read of pure
// layout constants declares no `countBearing` and owes no second scale. Grading that `unverifiable`
// held every such read below `pass` forever, which made the top grade unreachable in practice. So
// they return `NO_SUBJECTS` and cast no vote. What that is NOT is a licence to pass: `verdict()`
// still refuses a pass over zero subjects, and "nothing was measured" is still graded — once, by
// the parts whose subject is the ledger itself. The full rule, and the tension it resolves, is
// stated at `video-read-parts.mjs`.
import { unverifiable, verdict } from "./verdict.mjs";
import { resolveCitation } from "./video-read-citation.mjs";
import { layoutIndex } from "./video-read-layout.mjs";
import { NO_SUBJECTS } from "./video-read-parts.mjs";

const measurementsOf = (doc) => (Array.isArray(doc?.measurements) ? doc.measurements : []);
const at = (m, i) => `measurements[${m?.id ?? i}]`;

// ── D6b, steps 1 and 6: comparability ────────────────────────────────────────

/**
 * Both layout runs, named and cross-checked.
 *
 * The one check that is not bookkeeping: the native run's REQUESTED width must equal the capture
 * width the analyser itself measured. The native run is spawned first, off ffprobe's dimensions, so
 * this is two independent instruments agreeing about the source — and a run at the wrong width is
 * not a second scale, it is a second guess.
 */
export function comparabilityPart(rec) {
  const unit = "layout run(s)";
  const L = rec?.grids?.layout;
  const N = rec?.grids?.layoutNative;
  const why = (step) => rec?.steps?.[step]?.reason ?? "it has not run";
  if (!L && !N)
    return unverifiable(
      "neither layout run has produced a document, so this read has one frame grid and no comparability at all — run `video-read.mjs run --dir <read-dir>`",
      { of: 2, unit },
    );
  if (!L)
    return unverifiable(`the default-scale layout run produced nothing: ${why("layout")}`, {
      checked: 1,
      of: 2,
      unit,
    });
  if (!N)
    return unverifiable(
      `the native-scale re-run produced nothing: ${why("layoutNative")}. Every load-bearing count stays unverifiable until a second scale exists — one measurement of a count is not a count.`,
      { checked: 1, of: 2, unit },
    );

  const bad = [];
  if (L.captureSize?.w !== N.captureSize?.w || L.captureSize?.h !== N.captureSize?.h)
    bad.push(
      `the two runs disagree about the capture size (${L.captureSize?.w}x${L.captureSize?.h} vs ${N.captureSize?.w}x${N.captureSize?.h}) — two analyses of one video cannot describe two different videos`,
    );
  else if (N.requestedWidth !== L.captureSize?.w)
    bad.push(
      `the re-run was requested at --width ${N.requestedWidth} against a capture width of ${L.captureSize?.w} — that is not a NATIVE-scale second channel, it is a second coarse reading, and two coarse readings agreeing prove nothing about the resolution limit`,
    );
  if (bad.length)
    return verdict({ status: "fail", checked: 0, of: 2, unit, detail: bad.join("; ") });
  return verdict({
    status: "pass",
    checked: 2,
    of: 2,
    unit,
    detail: `analysis scale ${L.analysisScale} of capture at --width ${L.requestedWidth}, and ${N.analysisScale} at --width ${N.requestedWidth}`,
  });
}

/** The lines the verdict prints verbatim: the crop warning D6b step 6 requires, and the two other
 *  fusion parameters, because a scale check is not the only way two boxes fuse. */
export function comparabilityNotes(rec) {
  const out = [];
  for (const [name, g] of [
    ["layout", rec?.grids?.layout],
    ["layout-native", rec?.grids?.layoutNative],
  ]) {
    if (!g) continue;
    const b = g.crop?.bars ?? {};
    if (g.crop?.barPixels)
      out.push(
        `[!] ${name}: ${g.crop.barPixels} bar pixel(s) cropped (T${b.top ?? 0} B${b.bottom ?? 0} L${b.left ?? 0} R${b.right ?? 0}) — every coordinate in that document is normalized against the CROPPED frame, so a box from it is comparable ONLY to a box measured under the same crop`,
      );
    out.push(
      `${name}: scale ${g.analysisScale} of capture (analysis ${g.analysisSize?.w}x${g.analysisSize?.h} @ ${g.analysisFps}fps, cfr ${g.cfrFps}fps); fusion parameters closeRx=${g.closeRx} activityFrac=${g.activityFrac} — a scale change is not the only way two components fuse into one`,
    );
  }
  return out;
}

// ── D6a: the grid join ───────────────────────────────────────────────────────

/** Anything that would turn a layout time into a sweep frame. A `layoutRef` names a screen and a
 *  component and nothing temporal: on VFR footage the two timelines diverge and the manifest's
 *  `frames[].tS` is the ONLY mapping from a frame to a source instant (D6a rule 3). */
const TEMPORAL_KEYS = Object.freeze(["atS", "tS", "frame", "fps", "time", "timeS", "seconds"]);

/**
 * Every record standing on a layout box also stands on a sweep frame (D6a rule 2).
 *
 * Rule 1 — "a citation may only name a sweep extraction" — needs no code: the layout grid has no
 * registry entry, so a citation naming it cannot resolve.
 */
export function layoutJoinPart(measurementsDoc, layoutDoc, opts = {}) {
  const unit = "layout reference(s)";
  const rows = measurementsOf(measurementsDoc)
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m?.layoutRef != null);
  // NO SUBJECTS, not "could not check": a read whose numbers stand on frames rather than on boxes
  // owes no grid join, and holding it below `pass` for a dimension it never used is not honesty.
  if (!rows.length) return NO_SUBJECTS;
  if (!layoutDoc)
    return unverifiable(
      `${rows.length} measurement(s) carry a layoutRef and there is no layout.json to resolve it against — a reference into a document that does not exist names nothing`,
      { of: rows.length, unit },
    );

  const index = layoutIndex(layoutDoc);
  const bad = [];
  const soft = [];
  let ok = 0;
  for (const { m, i } of rows) {
    const where = at(m, i);
    const ref = m.layoutRef;
    const crossed = TEMPORAL_KEYS.filter((k) => ref?.[k] !== undefined);
    if (crossed.length) {
      bad.push(
        `${where}.layoutRef carries ${crossed.join(", ")} — the layout grid is CFR-resampled and no arithmetic converts one of its times into a sweep frame number. A layoutRef names a screen and a component; the frame comes from the citation.`,
      );
      continue;
    }
    const screen = index.get(ref?.screenId);
    if (!screen?.comps.has(ref?.componentId)) {
      bad.push(
        `${where}.layoutRef names ${JSON.stringify(ref?.screenId ?? null)}/${JSON.stringify(ref?.componentId ?? null)}, which is not a screen and component of this read's layout.json`,
      );
      continue;
    }
    const r = resolveCitation(m.citation, opts);
    if (r.grade === "pass") ok++;
    else if (r.grade === "fail")
      bad.push(
        `${where} stands on layout box ${ref.componentId} and its sweep citation does not resolve (${r.refusal ?? r.sweep}: ${r.reason}) — a layout box with no resolving citation is a component boxed on a frame nobody can produce`,
      );
    else soft.push(`${where}: ${r.reason ?? r.refusal}`);
  }
  const of = rows.length;
  if (bad.length) return verdict({ status: "fail", checked: ok, of, unit, detail: bad.join("; ") });
  if (soft.length) return unverifiable(soft.join("; "), { checked: ok, of, unit });
  return verdict({ status: "pass", checked: ok, of, unit });
}

// ── D6b, steps 2-5: the two-scale count rule ─────────────────────────────────

/** The `resolution` gap a disagreement becomes (D9's vocabulary, so S5 lands it verbatim). */
export function countScaleGap(m, scales) {
  const readings = scales.map((s) => `${s.width}px=${s.count}`).join(", ");
  return {
    id: `count-at-resolution-limit-${String(m?.id ?? "unknown").toLowerCase()}`,
    question: `How many items does "${m?.what}" actually hold? Two analysis scales of the same recording disagree (${readings}), so this count sits at the instrument's resolution limit and neither reading may be published.`,
    limitKind: "resolution",
    remedy:
      "Look harder: a closer or higher-resolution clip of the same screen, or a frame where the element is fully exposed. A capacity error manufactured by the measurement is indistinguishable, in a gap list, from a capacity error in the game.",
    disposition: "open",
    loadBearing: true,
    subjectKind: "count",
    source: "video-read.countBearing",
  };
}

/** The declared reading against the layout run it names, where that run can answer. */
function crossCheck(m, entry, docs) {
  const doc = docs.get(entry.width);
  if (!doc || !m.layoutRef) return null;
  const comp = layoutIndex(doc).get(m.layoutRef.screenId)?.comps.get(m.layoutRef.componentId);
  const n = comp?.count?.count;
  if (typeof n !== "number") return null; // the box did not segment the same way at this scale
  return n === entry.count
    ? null
    : `the ${entry.width}px entry declares ${entry.count} and layout run --width ${entry.width} counts ${n} for ${m.layoutRef.componentId}`;
}

export function countBearingPart(measurementsDoc, rec, docs = new Map()) {
  const unit = "load-bearing count(s)";
  const list = measurementsOf(measurementsDoc);
  const widths = [rec?.grids?.layout?.requestedWidth, rec?.grids?.layoutNative?.requestedWidth];
  const bad = [];
  const soft = [];

  // TYPED, never inferred: a `count` that does not say whether it is load-bearing has not decided,
  // and the flag is what routes it into the two-scale rule.
  for (const [i, m] of list.entries())
    if (m?.kind === "count" && typeof m?.countBearing !== "boolean")
      bad.push(
        `${at(m, i)} is a count and does not declare countBearing — a count a plan would turn into an array length is load-bearing and owes a second scale; one that is not has to say so`,
      );

  const bearing = list.map((m, i) => ({ m, i })).filter(({ m }) => m?.countBearing === true);
  // NO SUBJECTS. `countBearing: false` is an explicit "this count is not load-bearing" and owes no
  // second scale, and a read with no counts at all owes none either. The undeclared case is a
  // different rule and is already in `bad` above — it is a count that has not decided, and it stays
  // a fail, so this branch can never swallow one.
  if (!bearing.length && !bad.length) return NO_SUBJECTS;

  let ok = 0;
  for (const { m, i } of bearing) {
    const where = at(m, i);
    const scales = Array.isArray(m.scales) ? m.scales : [];
    if (scales.length < 2) {
      soft.push(
        `${where} is load-bearing and carries ${scales.length} scale reading(s) — ONE MEASUREMENT OF A COUNT IS NOT A COUNT. It owes a reading from the default run and one from the native-scale re-run.`,
      );
      continue;
    }
    const declared = scales.map((s) => s?.width);
    const missing = widths.filter((w) => w != null && !declared.includes(w));
    const foreign = declared.filter((w) => !widths.includes(w));
    if (widths.some((w) => w == null)) {
      soft.push(
        `${where}: one of the two layout runs has no recorded width, so its reading cannot be attributed`,
      );
      continue;
    }
    if (missing.length || foreign.length) {
      bad.push(
        `${where}.scales names width(s) ${JSON.stringify(declared)} against the runs this read actually made (${JSON.stringify(widths)})${foreign.length ? " — a reading attributed to an instrument nobody ran" : ""}`,
      );
      continue;
    }
    const mismatched = scales.map((s) => crossCheck(m, s, docs)).filter(Boolean);
    if (mismatched.length) {
      bad.push(
        `${where}: ${mismatched.join("; ")} — the record and the layout run it cites disagree`,
      );
      continue;
    }
    const counts = [...new Set(scales.map((s) => s?.count))];
    if (counts.length > 1) {
      const gap = countScaleGap(m, scales);
      bad.push(
        `${where} ("${m.what}") counts ${scales.map((s) => `${s.width}px=${s.count}`).join(" vs ")} — TWO SCALES DISAGREE, and the disagreement is the finding, not a tie-break: neither reading is published, and this becomes the resolution gap "${gap.id}"`,
      );
      continue;
    }
    ok++;
  }

  const of = bearing.length;
  if (bad.length)
    return verdict({
      status: "fail",
      checked: ok,
      of: of || bad.length,
      unit,
      detail: bad.join(" | "),
    });
  if (soft.length) return unverifiable(soft.join(" | "), { checked: ok, of, unit });
  return verdict({ status: "pass", checked: ok, of, unit });
}
