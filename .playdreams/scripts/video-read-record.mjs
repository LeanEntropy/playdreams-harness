// video-read-record — the `read.json` record and the rules that decide whether a NUMBER may be
// emitted from it.
//
// Four things live here, and they are one idea: what a read must have STATED before it is allowed
// to publish a measurement.
//
//   the record     `read.json` — the declared measurement basis, the per-clip provenance, the two
//                  named frame grids, the step ledger, the validation and hand-off logs.
//   provenance     D10b. `resolution`, `aspect`, `captureDevice`, `buildType`, `exclusions[]` — all
//                  required before a measurement may be emitted. A debug capture carried an
//                  `LVL`/`LVLS` selector disc at a fixed position in every gameplay frame; read as
//                  real UI it becomes a game object for something the game does not have.
//   the caps       D7. Refused BEFORE ffmpeg runs, with one remedy: narrow `--spans`. Never "lower
//                  --fps" — the sampling rate is not a disk budget.
//   the gap join   D3/D4. "This is unresolved" and "here is the number" are contradictory claims
//                  about one subject, and a `not-applicable` row BLOCKS its subject rather than
//                  deleting it: silent inapplicability is indistinguishable from a pass.
//
// THE OTHER TWO S2 MODULES. The design put all of S2's library code in one file; it runs to ~630
// lines, so it is split on the two seams it already had. The filesystem and identity refusals —
// containment, ids, the lock, atomic publish, the basis hash — are in `video-read-primitives.mjs`
// (the name the design's own containment test already carries). The pixel-domain gate
// `isNormalRenderState` (D10c) is in `video-read-frame.mjs`, which is where the frame-selection
// helpers that must be conjoined with it will land.
//
// NOT HERE, and not in S2: the sweep/spans/camera wiring (S3), layout and comparability (S4), the
// absence list's own authoring (S5), the hand-off and `check-plan` (S6).
import { readFileSync } from "node:fs";

import { resolveSpans } from "./footage-sweep.mjs";
import { MEASUREMENT_KINDS } from "./reference-vocabulary.mjs";
import { containedPath, idProblems, refuse, writeAtomic } from "./video-read-primitives.mjs";

export const SCHEMA_VERSION = 1;

// ── the record ───────────────────────────────────────────────────────────────
export const BUILD_TYPES = Object.freeze(["shipped", "debug", "unknown"]);

export function newRecord({ clipId, dir, source, basis, what = null, caps }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    clipId,
    dir,
    createdAtUtc: new Date().toISOString(),
    what,
    // The measurement basis, as TYPED by the operator and never defaulted (D7): a composer that
    // picked fps, width and spans itself would be inventing the very basis the four-part citation
    // exists to make traceable.
    basis,
    source,
    caps,
    // TWO DIFFERENT SAMPLINGS OF ONE VIDEO, named so a layout box can never be mistaken for a
    // citation (D6a). The layout analyser CFR-normalizes the source and cuts its own frames from
    // that file, so its times sit on a resampled timeline and no arithmetic converts one grid to
    // the other. Filled by the sweep (S3) and the two layout runs (S4); `null` means not yet run.
    grids: { sweep: null, layout: null, layoutNative: null },
    // Resume is by COMPLETED STEP, never by file existence — `footage-reference-layout.mjs` caches
    // by existence and an interrupted run therefore looks complete to the next one.
    steps: {},
    relatedReads: [],
    frameDigests: null,
    validations: [],
    handoffs: [],
  };
}

export const recordPath = (readRoot) => containedPath(readRoot, "read.json");

export function loadRecord(readRoot) {
  try {
    return JSON.parse(readFileSync(recordPath(readRoot), "utf8"));
  } catch {
    return null;
  }
}

export function saveRecord(readRoot, doc) {
  writeAtomic(recordPath(readRoot), `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

// ── provenance (D10b) ────────────────────────────────────────────────────────
/** Every field D10b requires before a NUMBER may be emitted. An empty list = the intake is complete. */
export function provenanceProblems(source) {
  const p = [];
  if (!source || typeof source !== "object") return ["read.json carries no source block"];
  if (!source.resolution)
    p.push(
      "source.resolution is not recorded — every layout constant is valid only at the resolution it came from",
    );
  if (!source.aspect)
    p.push(
      "source.aspect is not recorded — a normalized box from a 20:9 phone capture is not a 16:9 layout",
    );
  if (!source.captureDevice)
    p.push(
      "source.captureDevice is not recorded — a device capture and a desktop capture crop and letterbox differently",
    );
  if (!BUILD_TYPES.includes(source.buildType))
    p.push(
      `source.buildType must be one of ${BUILD_TYPES.join(" | ")} — "unknown" is a permitted answer and says the exclusions list may be incomplete, but it has to be TYPED, not left blank`,
    );
  if (!Array.isArray(source.exclusions))
    p.push(
      "source.exclusions must be an array — every non-shipped affordance NAMED, with its box and the evidence that decided it. A named exclusion beats a silent one, and an unrecognised debug affordance reads as real UI.",
    );
  else
    for (const [i, e] of source.exclusions.entries())
      for (const k of ["id", "box", "evidence", "decidedBy"])
        if (!e?.[k])
          p.push(
            `source.exclusions[${i}]: missing "${k}" — an exclusion without its evidence is an assertion`,
          );
  return p;
}

// ── the declared basis, and the caps (D7) ────────────────────────────────────
export const CAPS = Object.freeze({
  maxDurationS: 1800,
  maxBytes: 4 * 1024 ** 3,
  maxFrames: 20000,
});

/** `--fps` / `--width`: `native` or a positive number. Required, so there is no default to return. */
export function parseRateArg(v, flag) {
  if (v === "native") return "native";
  const n = Number(v);
  if (!(n > 0))
    refuse(
      `--${flag} must be a positive number or "native", got ${JSON.stringify(v)}. It is REQUIRED: it is the measurement basis, and a caller that picks it silently invents the very thing the four-part citation exists to make traceable.`,
    );
  return n;
}

/**
 * `"0:12.4,30:41.2"` or the literal `whole`. `whole` is an explicit statement that the whole clip
 * is one span — a choice, typed — and its window stays UNRESOLVED here: it is the clip's duration,
 * which only ffprobe knows, and probing is the sweep's step (S3).
 */
export function parseSpansArg(v) {
  if (v === "whole") return { raw: "whole", whole: true, spans: null };
  if (typeof v !== "string" || !v.trim())
    refuse(
      '--spans is REQUIRED: "<start>:<end>[,<start>:<end>…]" in seconds, or the literal "whole"',
    );
  return { raw: v, whole: false, spans: resolveSpans(v, null) };
}

export const projectedFrames = (spans, fps) =>
  Array.isArray(spans) && typeof fps === "number"
    ? Math.ceil(spans.reduce((a, s) => a + (s.endS - s.startS), 0) * fps)
    : null;

/**
 * The caps, refused BEFORE ffmpeg runs. A breach prints the arithmetic and names ONE remedy:
 * narrow `--spans`. It must NOT suggest lowering `--fps`. Lowering the rate is not a way to fit
 * under a disk budget; it is a change to what the read is CAPABLE OF FINDING, and offering it as a
 * remedy is how a 1 fps dump comes to conclude a 1.96 s title screen does not exist.
 *
 * `durationS` is `null` until the probe has run and `spans`/`fps` are `null` on `--spans whole` or
 * `--fps native`, so a cap that is not yet computable is reported as UNCHECKED by the caller rather
 * than silently passed here. Projected BYTES are deliberately absent: PNG size is content-dependent
 * and a refusal on an estimate would be a guess wearing a limit.
 */
export function capProblems(
  { bytes = null, durationS = null, spans = null, fps = null },
  caps = CAPS,
) {
  const p = [];
  const remedy =
    "Remedy: narrow --spans. Do NOT lower --fps — the sampling rate is not a disk budget.";
  if (bytes !== null && bytes > caps.maxBytes)
    p.push(`source file is ${bytes} bytes, over the ${caps.maxBytes}-byte hard cap. ${remedy}`);
  if (durationS !== null && durationS > caps.maxDurationS)
    p.push(`source is ${durationS}s, over --max-duration ${caps.maxDurationS}s. ${remedy}`);
  const n = projectedFrames(spans, fps);
  if (n !== null && n > caps.maxFrames)
    p.push(
      `projected frames = (${spans.map((s) => `${s.endS}-${s.startS}`).join(") + (")}) x ${fps}fps = ${n}, over --max-frames ${caps.maxFrames}. ${remedy}`,
    );
  return p;
}

/** Which caps this invocation could actually compute. An unmeasured cap is never a pass. */
export function capsUnchecked({ durationS = null, spans = null, fps = null }) {
  const u = [];
  if (durationS === null) u.push("source duration (needs the ffprobe result — the sweep step)");
  if (projectedFrames(spans, fps) === null)
    u.push(
      'projected frame count (needs a numeric --fps and resolved spans — "native" and "whole" resolve at the sweep)',
    );
  return u;
}

// ── the gap join (D3, D4) ────────────────────────────────────────────────────
// The gap vocabulary is `LIMIT_KINDS` and the optional `subjectKind` is drawn from
// `MEASUREMENT_KINDS` — both canonical, in `reference-vocabulary.mjs`. A fifth gap language keyed
// on measurement kinds alone would answer none of "can looking harder, filming, or neither close
// this", which is the whole job of the four limit kinds.

// A short stoplist for rule 3's token heuristic ONLY. `reference-measurements.mjs` carries a richer
// private one; it is not exported, and widening a validator this tool does not own to sharpen a
// HEURISTIC is the wrong trade — rule 3 reports a finding, it never refuses.
const GENERIC = new Set(
  "a an and are at be by do does for from has have in is it its of on or the to what when where which with".split(
    " ",
  ),
);
const tokens = (s) =>
  new Set(
    String(s ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 2 && !GENERIC.has(t)),
  );

/** Only `supplied` resolves a gap — asking is not answering (`reference-absence.mjs:62-68`). */
export const gapOpen = (g) => g?.disposition !== "supplied";
export const gapNotApplicable = (g) => g?.notApplicable === true;

/**
 * D3's join rules 1-3. Rule 4 (every open gap in the hand-off's UNRESOLVED block) belongs to the
 * hand-off renderer, S6.
 *
 *   1. every gap id is well-formed and unique          -> problem (fail)
 *   2. no measurement carries a gapId whose gap is not `supplied`, and none carries a
 *      NOT-APPLICABLE gap's id at all                  -> problem (fail)
 *   3. a measurement of an open gap's `subjectKind` sharing a whole token with its `question`
 *                                                      -> FINDING, never a refusal
 *
 * A `gapId` naming no gap at all is graded with rule 2, which the design leaves open: an unknown id
 * is not `supplied` either, and a measurement pointing at nothing reads as a resolved question.
 */
export function gapJoin(measurementsDoc, absenceDoc) {
  const gaps = Array.isArray(absenceDoc?.gaps) ? absenceDoc.gaps : [];
  const problems = [];
  const findings = [];
  const byId = new Map();

  for (const [i, g] of gaps.entries()) {
    problems.push(...idProblems(g?.id, `gaps[${i}].id`));
    if (g?.id && byId.has(g.id))
      problems.push(
        `gaps[${i}]: duplicate gap id "${g.id}" — an id naming two gaps is ambiguous in every hand-off and every plan that cites it`,
      );
    else if (g?.id) byId.set(g.id, g);
    if (gapNotApplicable(g) && !g?.notApplicableBecause)
      problems.push(
        `gaps[${i}] (${g?.id ?? "?"}): notApplicable with no notApplicableBecause — "this game has no such element" is a claim and owes its reason`,
      );
    if (g?.subjectKind !== undefined && !MEASUREMENT_KINDS.includes(g.subjectKind))
      problems.push(
        `gaps[${i}] (${g?.id ?? "?"}): subjectKind must be one of ${MEASUREMENT_KINDS.join(" | ")}`,
      );
  }

  const records = Array.isArray(measurementsDoc?.measurements) ? measurementsDoc.measurements : [];
  for (const [i, m] of records.entries()) {
    const where = `measurements[${m?.id ?? i}]`;
    if (m?.gapId !== undefined && m?.gapId !== null) {
      const g = byId.get(m.gapId);
      if (!g)
        problems.push(
          `${where}: carries gapId "${m.gapId}", which names no gap in this read's absence list — a measurement pointing at nothing reads as a resolved question`,
        );
      else if (gapNotApplicable(g))
        problems.push(
          `${where}: carries gapId "${m.gapId}", a NOT-APPLICABLE gap (${g.notApplicableBecause ?? "no reason recorded"}) — a number measured for a subject this game does not have is a number about something else`,
        );
      else if (gapOpen(g))
        problems.push(
          `${where}: carries gapId "${m.gapId}", whose disposition is "${g.disposition ?? "unrecorded"}" — only "supplied" resolves a gap. "This is unresolved" and "here is the number" are contradictory claims about one subject.`,
        );
    }
    const mt = tokens(m?.what);
    for (const g of byId.values()) {
      if (!gapOpen(g) && !gapNotApplicable(g)) continue;
      if (!g.subjectKind || g.subjectKind !== m?.kind) continue;
      const shared = [...tokens(g.question)].filter((t) => mt.has(t));
      if (shared.length)
        findings.push(
          `${where} ("${m?.what}") shares "${shared.join('", "')}" with unresolved gap "${g.id}" of the same kind (${g.subjectKind}) — check it is not that gap's own subject under another name`,
        );
    }
  }

  const rows = [...byId.values()];
  return {
    problems,
    findings,
    gaps: rows,
    open: rows.filter((g) => gapOpen(g) && !gapNotApplicable(g)),
    notApplicable: rows.filter(gapNotApplicable),
  };
}
