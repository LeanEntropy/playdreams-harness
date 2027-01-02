// video-read-handoff — the exact TEXT a hand-off delivers (design D8).
//
// AN ANALYSIS RECORD NOBODY CAN ACT ON IS WORTHLESS, AND A HAND-OFF NOBODY CAN RECONSTRUCT IS WORSE:
// it becomes the version of the footage everyone remembers and nobody can check. So the block is
// never merely printed — it is stored, hashed and re-checkable. That half (the basis binding, the
// storage, the drift report) is `video-read-handoff-verdict.mjs`, on the tree's established seam:
// the stage module DERIVES, the `-verdict` module GRADES. This file renders and decides nothing.
//
// EVERYTHING IT PRINTS COMES OFF THE RECORD AND THE THREE DOCUMENTS. Nothing is recomputed here, so
// the block and the validation the caller bound it to describe ONE basis. Where a value can only be
// known by re-measuring — whether the byte witness still MATCHES, why a validate was unverifiable —
// the block reports what the record actually holds and says so, rather than implying a fresh check.
//
// AND ONE THING THE BLOCK DOES NOT COVER, stated because a reader cannot see it: `layout-native.json`
// is NOT one of the six basis records. The second scale is load-bearing evidence (D6b) that the basis
// hash does not witness — a native re-run can change under a delivered hand-off without moving its
// hash. So the COMPARABILITY line reports the second scale FROM THE RECORD and says outright that
// the basis does not cover it, rather than implying a coverage it lacks.
import { readFileSync } from "node:fs";
import path from "node:path";

import { SCOPE_STATE } from "./paths.mjs";
import { frameIndex } from "./reference-vocabulary.mjs";
import { MARK } from "./verdict.mjs";
import { absenceBlocks } from "./video-read-absence.mjs";

const listOf = (x) => (Array.isArray(x) ? x : []);
const frameLabel = (f) => {
  const n = frameIndex(f);
  return n === null ? String(f ?? "?") : `f_${String(n).padStart(5, "0")}`;
};

// ── the block ────────────────────────────────────────────────────────────────

function sourceBlock(rec) {
  const s = rec.source ?? {};
  const out = [
    `SOURCE: ${s.path}  sha256 ${String(s.sha256 ?? "").slice(0, 12)}  ${s.resolution ?? "resolution UNRECORDED"}  ${s.aspect ?? "aspect UNRECORDED"} aspect  ${rec.caps?.durationS ?? "?"}s`,
    `        build: ${s.buildType ?? "UNRECORDED"}   device: ${s.captureDevice ?? "UNRECORDED"}`,
  ];
  // D10b, one line each. A named exclusion beats a silent one: an unrecognised debug affordance
  // read as real UI becomes a game object for something the game does not have.
  for (const e of listOf(s.exclusions))
    out.push(`        excluded: ${e.id} at ${JSON.stringify(e.box)} — ${e.evidence}`);
  return out;
}

/** Both grids, on their own lines, so a layout box can never be mistaken for a citation (D6a r4). */
function gridBlock(rec) {
  const g = rec.grids ?? {};
  const out = [];
  if (!g.sweep)
    out.push("GRID/sweep:  NONE — no sweep has run, so nothing in this read is citable");
  else {
    const w = rec.frameDigests?.frames?.length;
    out.push(
      `GRID/sweep:  ${g.sweep.extraction}  ${g.sweep.frameCount} frames @ ${g.sweep.fpsExtraction}fps  ${g.sweep.width}x${g.sweep.height}`,
      `             (fpsNominal ${g.sweep.fpsNominal} / fpsAverage ${g.sweep.fpsAverage}; timestamps are source PTS)`,
      // "recorded", not "match": a match is only knowable by re-sampling the bytes, which validate
      // did and this renderer does not. The stored validation carries no reason field to quote.
      `             sweep state: ${g.sweep.sweepState}   bytes witnessed: ${w ? `recorded, ${w} frame(s)` : "unrecorded — no frame set has been witnessed"}`,
    );
  }
  if (!g.layout)
    out.push(
      `GRID/layout: NONE — ${rec.steps?.layout?.reason ?? "the default-scale layout run has not produced a document"}`,
    );
  else {
    const b = g.layout.crop?.bars ?? {};
    out.push(
      `GRID/layout: cfr ${g.layout.cfrFps}fps, analysis ${g.layout.analysisFps}fps at ${g.layout.analysisSize?.w}x${g.layout.analysisSize?.h}`,
      `             analysis scale ${g.layout.analysisScale} of capture; crop bars T${b.top ?? 0} B${b.bottom ?? 0} L${b.left ?? 0} R${b.right ?? 0} (ANALYSIS pixels)`,
      "             a DIFFERENT sampling of the same video — its times do not convert to sweep frames",
    );
  }
  return out;
}

/** D6b: a count is not believed until it survives a scale change, so the reader is told, once and
 *  in one line, whether this read HAS a second scale at all. */
function comparabilityLine(rec) {
  const L = rec.grids?.layout;
  const N = rec.grids?.layoutNative;
  if (L && N)
    return `COMPARABILITY: default --width ${L.requestedWidth} (scale ${L.analysisScale}) vs native --width ${N.requestedWidth} (scale ${N.analysisScale}) — every load-bearing count below is read at BOTH, and disagreement is a finding, never a tie-break. layout-native.json is NOT in the basis hash above.`;
  return `COMPARABILITY: ONE SCALE ONLY — ${rec.steps?.layoutNative?.reason ?? "the native-scale re-run has not produced a document"}. No load-bearing count in this read is corroborated; one measurement of a count is not a count.`;
}

function spansBlock(rec, spansDoc) {
  const s = rec.spanSet;
  const set = !s
    ? "never consulted"
    : s.ok
      ? s.selectedIds
        ? `user-validated (${s.selectedIds.join(", ")})`
        : "single-regime"
      : `REFUSED — ${s.refusal}`;
  const out = [
    `SPANS:  (camera regimes: ${s?.regimes?.join(", ") ?? "unclassified"}, EXPERIMENTAL classifier fed to the span-set refusal ONLY, never to a measurement; span set ${set})`,
  ];
  for (const sp of listOf(spansDoc?.spans)) {
    const b = sp.boundaries ?? {};
    out.push(
      `  ${sp.id}  ${frameLabel(sp.fromFrame)}..${frameLabel(sp.toFrame)}  — ${sp.what}${b.start || b.end ? `  [start: ${b.start ?? "?"}  end: ${b.end ?? "?"}]` : ""}`,
    );
  }
  if (out.length === 1) out.push("  (no span is registered in this read)");
  return out;
}

function measuredBlock(measDoc) {
  const list = listOf(measDoc?.measurements);
  const out = ["MEASURED (every citation below resolved to a frame that exists):"];
  if (!list.length)
    return [...out, "  (nothing — this read is extracted and nothing has been measured yet)"];
  for (const m of list) {
    const c = m.citation ?? {};
    out.push(
      `  ${m.id}  ${m.what} = ${JSON.stringify(m.value)}   [${c.clip}, ${frameLabel(c.frame)}, ${c.extraction}, ${c.fps}fps]`,
    );
    if (m.screenDecl)
      out.push(
        `         screen: ${m.screenDecl.screenId} — census ${listOf(m.screenDecl.census).length} band(s), readouts ${listOf(m.screenDecl.readouts).length}, declared and verified against the cited frame`,
      );
    if (m.startAnchored === true) out.push(`         anchor: startAnchored "${m.progressReadout}"`);
    else if (m.remainderOnly === true)
      out.push(
        "         anchor: remainderOnly — this measures what REMAINED at the cited frame, NEVER the authored initial count",
      );
    if (m.countBearing === true) {
      const sc = listOf(m.scales);
      const agree = new Set(sc.map((x) => x?.count)).size === 1;
      out.push(
        `         count: ${sc.map((x) => `${x.width}px=${x.count}`).join(", ") || "one scale only"} — ${sc.length < 2 ? "UNCORROBORATED" : agree ? "agreed" : "DISAGREED, published by neither"}`,
      );
    }
    // D12: a duration has ONE channel and nothing corroborates an interval. The sharpest known gap.
    if (m.kind === "timing")
      out.push(
        "         one channel: a duration is sampled at the sweep rate and nothing corroborates the interval — prefer a count or a boundary wherever the question allows it",
      );
  }
  return out;
}

function layoutBlock(rec, readRoot) {
  const g = rec.grids?.layout;
  if (!g) return [];
  return [
    `LAYOUT:  ${g.counts?.screens} screens, ${g.counts?.components} components — ${path.join(readRoot, "layout.json")}`,
    `         every box is normalized to the CROPPED ${g.captureSize?.w}x${g.captureSize?.h}, aspect ${rec.source?.aspect ?? "UNRECORDED"}, and valid only there`,
    "         one channel (D12): a box's POSITION is measured once. A second clip at another aspect is the second channel; a cross-clip difference is REFLOW until that is ruled out.",
  ];
}

/** D11, when declared. `--related` is not yet a flag, so this is empty on every read today — and
 *  printing the axis line only when a pair exists is what keeps it from reading as a claim. */
function relatedBlock(rec) {
  const list = listOf(rec.relatedReads);
  if (!list.length) return [];
  return [
    ...list.map(
      (r) =>
        `RELATED READS:  ${r.clipId} (${r.aspect ?? "?"}, ${r.buildType ?? "?"}) — ${r.relation ?? "?"}`,
    ),
    `                axis not exercised by this pair: ${list.find((r) => r.axisNotExercised)?.axisNotExercised ?? "UNDETERMINED"}`,
  ];
}

/**
 * §5. `/read-video` reads exactly two scope-state fields, read-only, and writes nothing — its only
 * contact with the ledger. On a reference lane claiming `done`, the Stop hook demands a fresh
 * `reference-route.mjs` pass bound to the current build bytes, and this read cannot satisfy it. The
 * hold is about the BUILD, not about this read; saying so here is cheaper than the confusion.
 */
function laneNote(readRoot) {
  try {
    const root = path.resolve(readRoot, "..", "..", "..", "..");
    const st = JSON.parse(readFileSync(path.join(root, SCOPE_STATE), "utf8"));
    if (st?.mode !== "reference" || st?.stage !== "done") return [];
    return [
      "NOTE (reference lane): this project's ledger reads mode=reference stage=done, so the turn-end hook",
      "      will hold for a fresh reference-route.mjs pass. That hold is about the BUILD, not about this",
      "      read — /read-video writes no route record and cannot satisfy it. Run the route.",
    ];
  } catch {
    return [];
  }
}

/** The exact text a hand-off delivers. Everything it prints comes off the record and the three
 *  documents; nothing is recomputed, so the block and the validation describe ONE basis. */
export function renderHandoff(readRoot, rec, basis, validation, docs) {
  const blocks = absenceBlocks(docs.absence, rec);
  const lines = [
    `READ: ${rec.clipId}  —  ${readRoot}`,
    `BASIS: ${basis.short}   (validate: ${MARK[validation.status]} ${validation.status}   checked ${validation.checked} of ${validation.of ?? "unknown"}   at ${validation.at})`,
    ...sourceBlock(rec),
    ...gridBlock(rec),
    comparabilityLine(rec),
    ...spansBlock(rec, docs.spans),
    ...measuredBlock(docs.measurements),
    ...layoutBlock(rec, readRoot),
    ...relatedBlock(rec),
    "UNRESOLVED — the shot list (do not build on these):",
  ];
  for (const g of blocks.unresolved)
    lines.push(
      `  ${g.id}  [${g.limitKind}]  ${g.question}`,
      `            remedy: ${g.remedy}   disposition: ${g.disposition}`,
    );
  if (!blocks.unresolved.length) lines.push("  (none open)");
  lines.push("NOT APPLICABLE (recorded, not removed):");
  for (const g of blocks.notApplicable) lines.push(`  ${g.id}  ${g.question} — ${g.because}`);
  if (!blocks.notApplicable.length) lines.push("  (none)");
  lines.push(
    blocks.absentAt.line,
    ...laneNote(readRoot),
    "NEXT: paste this block into /write-plan.",
    `      check a plan against it: video-read.mjs check-plan --dir ${readRoot} --plan <file>`,
    "      Every numeric constant a plan commits to cites an M-### from this read; a constant with no",
    "      citation is a DESIGN DECISION and says so. Nothing in UNRESOLVED or NOT APPLICABLE is built",
    "      as though it were measured — pick a value, cite the gap id, and say in the plan that you picked it.",
  );
  return `${lines.join("\n")}\n`;
}
