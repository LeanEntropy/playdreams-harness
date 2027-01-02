#!/usr/bin/env node
// reference-trace — Layer A of the gameplay fidelity oracle (plan v2 §5.1, I2).
// DETERMINISTIC CANDIDATE GENERATION for the reference trace: per-region temporal
// difference-energy series read out of ffmpeg, bursts detected in that series,
// and candidate actions attributed to them. It decides NOTHING about what an
// event means — §9 files event attribution under judgment, so every action must
// pass through applyLabels() before the trace is usable.
//
// Reuses I1 unmodified: CFR normalisation is cfrNormalizeArgs from
// footage-spans.mjs, span selection is selectSpans, ffmpeg discovery is
// jen-frames-ffmpeg.mjs. Nothing here re-implements either.
//
// RAW VIDEO NEVER ENTERS AN AGENT CONTEXT: ffmpeg emits a metadata text stream,
// this module parses it to numbers, and callers get compact JSON.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SCHEMA_VERSION = 1;
export const DEFAULTS = {
  enterMad: 6, // burst opens at median + enterMad * MAD
  exitMad: 3, // ...and closes below median + exitMad * MAD
  mergeGapS: 0.15, // sub-threshold dips shorter than this stay inside one burst
  minDurS: 0.04, // a single-sample spike is noise, not an event
  attributionWindowS: 0.35, // an input is attributed to a response inside this window
};

// ── ffmpeg argv builders (pure) ──────────────────────────────────────────────

// Per-frame temporal difference energy over ONE region. `tblend=difference` then
// `signalstats` makes ffmpeg compute the frame-to-frame delta itself, so a
// 4000-frame clip is measured in one streaming pass with no frame ever held in
// memory (and none ever written where an agent could read it).
export function regionEnergyArgs({ video, region }) {
  const { x, y, w, h } = region;
  return [
    "-hide_banner",
    "-i",
    video,
    "-vf",
    `crop=${w}:${h}:${x}:${y},tblend=all_mode=difference,signalstats,metadata=print:file=-`,
    "-an",
    "-f",
    "null",
    "-",
  ];
}

// A contact sheet is the ONLY visual channel out of this module: N frames from a
// timestamp, downscaled and tiled into ONE image a human (or the agent) may look
// at. Never a frame directory.
export function contactSheetArgs({ video, atS, frames = 24, cols = 8, width = 144, out, crop }) {
  const rows = Math.ceil(frames / cols);
  const chain = [
    crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}` : null,
    `scale=${width}:-2`,
    `tile=${cols}x${rows}`,
  ]
    .filter(Boolean)
    .join(",");
  return [
    "-y",
    "-hide_banner",
    "-ss",
    String(atS),
    "-i",
    video,
    "-frames:v",
    String(frames),
    "-vf",
    chain,
    "-update",
    "1",
    out,
  ];
}

// ── parsers (pure) ───────────────────────────────────────────────────────────

// `metadata=print` emits a `frame:N pts:… pts_time:T` line followed by the
// filter's own keys. Pair YAVG to the frame line that preceded it; an orphan
// value is DROPPED rather than attached to the wrong frame.
export function parseFrameEnergy(text) {
  const out = [];
  let pending = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const head = raw.match(/frame:(\d+)\s+pts:\S+\s+pts_time:([\d.]+)/);
    if (head) {
      pending = { frame: Number(head[1]), atS: Number(head[2]) };
      continue;
    }
    const y = raw.match(/lavfi\.signalstats\.YAVG=([\d.]+)/);
    if (y && pending) {
      out.push({ ...pending, energy: Number(y[1]) });
      pending = null;
    }
  }
  return out;
}

// ── the capture's own precision floor (pure) ─────────────────────────────────

// What the CAPTURE RATE makes unknowable, independent of any algorithm. An event
// is observed at the first sampled frame at or after it happened, so each edge
// carries a detection error uniform in [0, 1/fps). A DURATION is the difference
// of two such errors: worst case one whole frame interval, sigma = interval/sqrt(6).
// Reported per measurement so a reader can tell a method limit from a capture limit.
export function quantisationLimits(fps, toleranceS = 0.04) {
  const interval = 1 / fps;
  return {
    fps,
    frameIntervalS: Number(interval.toFixed(6)),
    edgeWorstCaseS: Number(interval.toFixed(6)),
    durationWorstCaseS: Number(interval.toFixed(6)),
    durationSigmaS: Number((interval / Math.sqrt(6)).toFixed(6)),
    toleranceS,
    capturePrecisionExceedsTolerance: interval > toleranceS,
    note:
      interval > toleranceS
        ? `one frame interval (${(interval * 1000).toFixed(1)} ms) exceeds the +/-${(toleranceS * 1000).toFixed(0)} ms tolerance: the CAPTURE RATE, not the method, is the limiting factor on every duration here`
        : `one frame interval (${(interval * 1000).toFixed(1)} ms) is inside the tolerance`,
  };
}

// ── burst detection (pure) ───────────────────────────────────────────────────

export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Median absolute deviation — the robust scale estimate. A mean/stddev threshold
// is dragged upward by the very bursts it is meant to find.
export function mad(xs) {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

// Hysteresis burst detection over an energy series. Two thresholds so a noisy
// tail does not chop one animation into five events. Returns bursts with the
// FRAME INDICES that opened and closed them, because those indices are the
// evidence a claim cites.
export function detectBursts(series, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const energies = series.map((p) => p.energy);
  const base = median(energies);
  const scale = mad(energies) || 1e-9;
  const enter = o.enterThreshold ?? base + o.enterMad * scale;
  const exit = o.exitThreshold ?? base + o.exitMad * scale;
  const bursts = [];
  let cur = null;
  let quietSince = null;
  for (const p of series) {
    if (p.energy >= enter) {
      if (!cur)
        cur = {
          startS: p.atS,
          endS: p.atS,
          startFrame: p.frame,
          endFrame: p.frame,
          peak: p.energy,
          samples: 1,
        };
      else {
        cur.endS = p.atS;
        cur.endFrame = p.frame;
        cur.peak = Math.max(cur.peak, p.energy);
        cur.samples++;
      }
      quietSince = null;
      continue;
    }
    if (!cur) continue;
    if (p.energy >= exit) {
      cur.endS = p.atS;
      cur.endFrame = p.frame;
      cur.samples++;
      quietSince = null;
      continue;
    }
    if (quietSince === null) quietSince = p.atS;
    if (p.atS - quietSince >= o.mergeGapS) {
      bursts.push(cur);
      cur = null;
      quietSince = null;
    }
  }
  if (cur) bursts.push(cur);
  return bursts
    .map((b, i) => ({
      id: `EV-${String(i + 1).padStart(3, "0")}`,
      ...b,
      durationS: Number((b.endS - b.startS).toFixed(4)),
    }))
    .filter((b) => b.durationS >= o.minDurS)
    .map((b, i) => ({ ...b, id: `EV-${String(i + 1).padStart(3, "0")}` }));
}

// Gaps between consecutive bursts. The smallest one is the only honest read on
// input lockout from footage: it is an UPPER BOUND on the lock, never the lock.
export function interBurstGaps(bursts) {
  const gaps = [];
  for (let i = 1; i < bursts.length; i++)
    gaps.push(Number((bursts[i].startS - bursts[i - 1].endS).toFixed(4)));
  return gaps;
}

// A burst runs from the first frame that shows the change to the last one that
// does, so a duration d is observed as d rounded UP onto the frame grid: the raw
// measurement is biased HIGH by up to one interval. The unbiased point estimate
// subtracts half an interval; the uncertainty stays a full interval either way.
// Reported alongside the raw number, never instead of it.
export function debiasDuration(measuredS, limits) {
  const half = (limits?.frameIntervalS ?? 0) / 2;
  return {
    measuredS: Number(measuredS.toFixed(4)),
    debiasedS: Number((measuredS - half).toFixed(4)),
    plusMinusS: Number((limits?.frameIntervalS ?? 0).toFixed(4)),
  };
}

// Descriptive stats plus the capture floor, so no consumer can quote a median
// without the error bar that belongs to it. `limitedBy` is judged on the INTER-
// QUARTILE range, not the full spread: one outlier must not be allowed to claim
// that a stereotyped animation is content-limited.
export function durationStats(values, limits) {
  const xs = [...values].sort((a, b) => a - b);
  if (!xs.length) return { n: 0, unknown: true, reason: "no measured intervals" };
  const q = (p) => xs[Math.min(xs.length - 1, Math.floor(p * (xs.length - 1)))];
  const iqr = q(0.75) - q(0.25);
  return {
    n: xs.length,
    minS: xs[0],
    p25S: Number(q(0.25).toFixed(4)),
    medianS: Number(median(xs).toFixed(4)),
    p75S: Number(q(0.75).toFixed(4)),
    maxS: xs[xs.length - 1],
    iqrS: Number(iqr.toFixed(4)),
    spreadS: Number((xs[xs.length - 1] - xs[0]).toFixed(4)),
    ...debiasDuration(median(xs), limits),
    captureFloorS: limits?.durationWorstCaseS ?? null,
    limitedBy: !limits
      ? "unknown"
      : iqr <= limits.durationWorstCaseS
        ? "capture-rate"
        : "method-or-content",
  };
}

// ── attribution (candidate generation only — the decision is the human's) ─────

// Pair each response burst with the input that plausibly caused it. TWO candidate
// onsets inside one window is `ambiguous` — never a pick. §9: "which onset is
// caused by which input" is judgment, and a script that guesses here is the exact
// failure mode this plan was rewritten to avoid.
export function attributeActions(responses, onsets, opts = {}) {
  const w = opts.attributionWindowS ?? DEFAULTS.attributionWindowS;
  return responses.map((r, i) => {
    const inWindow = onsets.filter((o) => o.atS <= r.startS && r.startS - o.atS <= w);
    const ambiguous = inWindow.length > 1;
    return {
      id: `ACT-${String(i + 1).padStart(3, "0")}`,
      atS: inWindow.length === 1 ? inWindow[0].atS : r.startS,
      responseId: r.id,
      candidateOnsets: inWindow.map((o) => o.atS),
      attribution: inWindow.length === 0 ? "unattributed" : ambiguous ? "ambiguous" : "single",
      evidence: {
        frames: [r.startFrame, r.endFrame],
        labelledBy: "candidate",
        confidence: ambiguous ? "ambiguous" : inWindow.length === 1 ? "medium" : "low",
      },
    };
  });
}

// The HUMAN LABELLING ROUND-TRIP. A candidate action is not in the trace until a
// label accepts it. `accept` promotes it, `correct` rewrites the fields the human
// fixed, `unknown` records the refusal to guess, and anything unlabelled is
// DROPPED with a reason — silence is never consent.
export function applyLabels(candidates, labels = {}, { labelledBy = "human" } = {}) {
  const kept = [];
  const dropped = [];
  for (const c of candidates ?? []) {
    const l = labels[c.id];
    if (!l) {
      dropped.push({ id: c.id, reason: "no human label — a candidate action is not evidence" });
      continue;
    }
    if (l.verdict === "reject") {
      dropped.push({ id: c.id, reason: l.reason ?? "rejected by the reviewer" });
      continue;
    }
    if (l.verdict === "unknown") {
      dropped.push({ id: c.id, reason: l.reason ?? "reviewer marked the attribution unknown" });
      continue;
    }
    if (l.verdict !== "accept" && l.verdict !== "correct") {
      dropped.push({ id: c.id, reason: `unknown label verdict "${l.verdict}"` });
      continue;
    }
    if (c.attribution === "ambiguous" && l.verdict !== "correct")
      dropped.push({
        id: c.id,
        reason:
          "ambiguous attribution may only be resolved by an explicit correction, never by acceptance",
      });
    else
      kept.push({
        id: c.id,
        atS: l.atS ?? c.atS,
        input: l.input ?? { kind: "inferred" },
        expect: l.expect ?? [],
        evidence: {
          ...c.evidence,
          ...(l.evidence ?? {}),
          labelledBy,
          confidence: l.confidence ?? c.evidence.confidence,
        },
      });
  }
  return { actions: kept, dropped };
}

// ── assembly ─────────────────────────────────────────────────────────────────

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function buildTrace({
  title,
  mechanic,
  screen,
  spanId,
  source,
  claims = [],
  actions = [],
  untestable = [],
  toleranceS = 0.04,
  now = () => new Date().toISOString(),
}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    title,
    mechanic,
    screen,
    spanId,
    frozenAt: now(),
    source,
    limits: quantisationLimits(source?.cfrFps ?? 0, toleranceS),
    tolerances: {
      durationS: toleranceS,
      scoreExact: true,
      transitionOrder: "strict",
      lockoutBound: "upper",
    },
    claims,
    actions,
    untestable,
  };
}

// CLI: node reference-trace.mjs --limits <fps> — the one thing worth asking this
// module without a video: what does this capture rate make unknowable?
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--limits");
  if (i < 0) {
    console.error("usage: reference-trace.mjs --limits <fps> [--tolerance <s>]");
    process.exit(1);
  }
  const fps = Number(argv[i + 1]);
  if (!(fps > 0)) {
    console.error("[X] --limits needs a positive frame rate");
    process.exit(1);
  }
  const t = argv.indexOf("--tolerance");
  console.log(
    JSON.stringify(quantisationLimits(fps, t >= 0 ? Number(argv[t + 1]) : 0.04), null, 2),
  );
}
