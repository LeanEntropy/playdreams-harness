import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyLabels,
  attributeActions,
  buildTrace,
  contactSheetArgs,
  debiasDuration,
  detectBursts,
  durationStats,
  mad,
  median,
  parseFrameEnergy,
  quantisationLimits,
  regionEnergyArgs,
} from "./reference-trace.mjs";

// A synthesized energy series: a quiet floor with N-sample bursts at known
// positions. Byte-repeatable, no ffmpeg, no video (plan v2 §13.1/§13.2).
function series({ n = 200, fps = 24, floor = 1, bursts = [] } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const b = bursts.find((x) => i >= x.at && i < x.at + x.len);
    out.push({ frame: i, atS: Number((i / fps).toFixed(6)), energy: b ? b.level : floor });
  }
  return out;
}

test("regionEnergyArgs crops before differencing and prints metadata to stdout", () => {
  const a = regionEnergyArgs({ video: "v.mp4", region: { x: 10, y: 20, w: 30, h: 40 } });
  const vf = a[a.indexOf("-vf") + 1];
  assert.ok(vf.startsWith("crop=30:40:10:20,"), "crop must be first so the diff is region-local");
  assert.ok(vf.includes("tblend=all_mode=difference"));
  assert.ok(vf.includes("metadata=print:file=-"));
  assert.ok(a.includes("-an"), "audio is out of the slice; never decode it");
});

test("contactSheetArgs tiles into ONE image — never a frame directory", () => {
  const a = contactSheetArgs({ video: "v.mp4", atS: 12.5, frames: 24, cols: 8, out: "sheet.png" });
  assert.ok(a.includes("-update"), "one output file, overwritten");
  assert.equal(a[a.indexOf("-frames:v") + 1], "24");
  assert.ok(a[a.indexOf("-vf") + 1].includes("tile=8x3"));
  assert.equal(a[a.length - 1], "sheet.png");
});

test("parseFrameEnergy pairs YAVG to its own frame and drops orphans", () => {
  const text = [
    "frame:0 pts:0 pts_time:0.0",
    "lavfi.signalstats.YAVG=2.5",
    "lavfi.signalstats.YAVG=99.0", // orphan: no frame line of its own
    "frame:1 pts:1 pts_time:0.041379",
    "lavfi.signalstats.YAVG=7.25",
  ].join("\n");
  const s = parseFrameEnergy(text);
  assert.deepEqual(
    s.map((p) => [p.frame, p.energy]),
    [
      [0, 2.5],
      [1, 7.25],
    ],
  );
});

test("quantisationLimits names the CAPTURE as the limiting factor when it is", () => {
  const slow = quantisationLimits(145 / 6, 0.04); // the real 24.17 fps capture
  assert.equal(slow.capturePrecisionExceedsTolerance, true);
  assert.ok(slow.note.includes("CAPTURE RATE"));
  assert.ok(Math.abs(slow.frameIntervalS - 0.041379) < 1e-5);
  const fast = quantisationLimits(120, 0.04);
  assert.equal(fast.capturePrecisionExceedsTolerance, false);
  assert.ok(!fast.note.includes("CAPTURE RATE"));
});

test("debiasDuration removes the half-interval round-up bias and keeps the error bar", () => {
  const lim = quantisationLimits(24, 0.04);
  const d = debiasDuration(0.25, lim);
  assert.equal(d.measuredS, 0.25);
  assert.ok(Math.abs(d.debiasedS - (0.25 - 1 / 48)) < 1e-4);
  assert.ok(Math.abs(d.plusMinusS - 1 / 24) < 1e-4);
});

test("median and mad are robust to the bursts they are used to find", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  // A huge outlier moves the mean but not the median/MAD.
  assert.equal(median([1, 1, 1, 1, 900]), 1);
  assert.equal(mad([1, 1, 1, 1, 900]), 0);
});

test("detectBursts finds bursts and merges a sub-threshold dip inside one", () => {
  const s = series({
    n: 120,
    fps: 24,
    floor: 1,
    bursts: [
      { at: 20, len: 6, level: 50 },
      { at: 27, len: 5, level: 50 }, // 1-frame dip: same animation, one burst
      { at: 80, len: 6, level: 50 },
    ],
  });
  const b = detectBursts(s, { mergeGapS: 0.15 });
  assert.equal(b.length, 2, "the 1-frame dip must not split one animation into two");
  assert.equal(b[0].startFrame, 20);
  assert.ok(b[1].startFrame >= 80);
});

test("detectBursts drops a single-sample spike as noise", () => {
  const s = series({ n: 100, fps: 24, floor: 1, bursts: [{ at: 40, len: 1, level: 99 }] });
  assert.equal(detectBursts(s, { minDurS: 0.04 }).length, 0);
});

test("durationStats judges limitedBy on the IQR, not on one outlier", () => {
  const lim = quantisationLimits(24, 0.04);
  const tight = [0.25, 0.25, 0.2708, 0.25, 0.2708, 2.5]; // one wild outlier
  const st = durationStats(tight, lim);
  assert.equal(st.limitedBy, "capture-rate", "a lone outlier must not claim content-limitation");
  const wide = durationStats([0.1, 0.5, 0.9, 1.4, 2.0], lim);
  assert.equal(wide.limitedBy, "method-or-content");
  assert.equal(durationStats([], lim).unknown, true);
});

test("attributeActions reports ambiguous when two onsets share one window — never a pick", () => {
  const responses = [{ id: "EV-001", startS: 1.0, startFrame: 24, endFrame: 30 }];
  const two = attributeActions(responses, [{ atS: 0.8 }, { atS: 0.9 }], {
    attributionWindowS: 0.35,
  });
  assert.equal(two[0].attribution, "ambiguous");
  assert.equal(two[0].evidence.confidence, "ambiguous");
  assert.deepEqual(two[0].candidateOnsets, [0.8, 0.9]);
  const one = attributeActions(responses, [{ atS: 0.85 }], { attributionWindowS: 0.35 });
  assert.equal(one[0].attribution, "single");
  assert.equal(one[0].atS, 0.85);
  const none = attributeActions(responses, [{ atS: 0.1 }], { attributionWindowS: 0.35 });
  assert.equal(none[0].attribution, "unattributed");
});

test("applyLabels drops an unlabelled candidate — silence is never consent", () => {
  const cands = attributeActions(
    [{ id: "EV-001", startS: 1, startFrame: 24, endFrame: 30 }],
    [{ atS: 0.9 }],
  );
  const { actions, dropped } = applyLabels(cands, {});
  assert.equal(actions.length, 0);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0].reason, /no human label/);
});

test("applyLabels refuses to ACCEPT an ambiguous attribution; only a correction resolves it", () => {
  const cands = attributeActions(
    [{ id: "EV-001", startS: 1, startFrame: 24, endFrame: 30 }],
    [{ atS: 0.8 }, { atS: 0.9 }],
  );
  const accepted = applyLabels(cands, { "ACT-001": { verdict: "accept" } });
  assert.equal(accepted.actions.length, 0);
  assert.match(
    accepted.dropped[0].reason,
    /ambiguous attribution may only be resolved by an explicit correction/,
  );
  const corrected = applyLabels(cands, {
    "ACT-001": { verdict: "correct", atS: 0.8, input: { kind: "tap" }, expect: [] },
  });
  assert.equal(corrected.actions.length, 1);
  assert.equal(corrected.actions[0].atS, 0.8);
  assert.equal(corrected.actions[0].evidence.labelledBy, "human");
});

test("applyLabels records an explicit unknown as a drop with its reason", () => {
  const cands = attributeActions(
    [{ id: "EV-001", startS: 1, startFrame: 2, endFrame: 4 }],
    [{ atS: 0.9 }],
  );
  const { actions, dropped } = applyLabels(cands, {
    "ACT-001": { verdict: "unknown", reason: "two tiles moved; cannot tell which was tapped" },
  });
  assert.equal(actions.length, 0);
  assert.match(dropped[0].reason, /cannot tell which was tapped/);
});

test("buildTrace stamps frozenAt and carries the capture limits into the trace", () => {
  const t = buildTrace({
    title: "T",
    spanId: "span-01",
    source: { path: "v.mp4", sha256: "a".repeat(64), durationS: 10, cfrFps: 145 / 6 },
    claims: [],
    now: () => "2026-08-01T00:00:00.000Z",
  });
  assert.equal(t.frozenAt, "2026-08-01T00:00:00.000Z");
  assert.equal(t.limits.capturePrecisionExceedsTolerance, true);
  assert.equal(t.tolerances.lockoutBound, "upper");
  assert.equal(t.tolerances.transitionOrder, "strict");
});
