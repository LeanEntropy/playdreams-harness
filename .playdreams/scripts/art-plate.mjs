// art-plate — reconstructing a full-screen backdrop that NO SINGLE FRAME shows.
//
// The gameplay backdrop is never visible whole: tiles, the tray and the HUD cover
// it. The occluders MOVE, so across enough frames most pixels are exposed at SOME
// point and a per-pixel temporal quantile recovers what was underneath.
//
// The hard part is not the estimator — it is knowing WHICH pixels it recovered. One
// screen state cannot tell "static background" from "static chrome": the HUD never
// moves either, so it looks as stable as an always-exposed patch of sky.
//
// So the plate is built from TWO INDEPENDENT SCREEN STATES sharing a backdrop but
// carrying DIFFERENT chrome (here: gameplay, and the level-complete screen). A
// pixel is accepted when the two CORROBORATE it — two layouts converging on one
// value is evidence no single state can give. Where they disagree, exactly one is
// chrome, and the tie-break is that every layer this game draws over the backdrop
// is BRIGHTER than it, so the darker candidate is the exposed one. That is the
// weaker claim, so it is emitted under its own class and counted separately.
//
// Where neither test resolves, the pixel is UNRECOVERABLE: left transparent and
// marked in the mask. Nothing is inpainted, mirrored, blurred or guessed — a hole
// tells the director where a fresh clip is needed; a fabricated fill tells them
// nothing at all.
export const PLATE_DEFAULTS = {
  agreeTol: 8, // channel units within which a frame "agrees with" the median
  moveTol: 24, // p95-p05 above this means an occluder passed over the pixel
  corroborateTol: 12, // max channel gap at which two state plates are the same pixel
  lowQ: 0.05,
  highQ: 0.95,
};

// class -> how the pixel got its value. Order is the report order.
export const PIXEL_CLASSES = ["corroborated", "a-only", "b-only", "conflict"];

// Grey level written into the coverage mask per class. Deliberately far apart so
// the mask is readable by eye as well as by code.
export const MASK_LEVELS = { corroborated: 255, "a-only": 170, "b-only": 110, conflict: 0 };

export function quantileFromHistogram(hist, n, q) {
  const target = Math.min(n - 1, Math.max(0, Math.floor(q * (n - 1))));
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += hist[v];
    if (seen > target) return v;
  }
  return 255;
}

// Per-pixel temporal statistics over a stack of RGB byte arrays.
// samples: array of Uint8Array, each `pixels * 3` long, all the same shape.
// Returns the median plate, how many frames agreed with it, and the robust range
// (p95-p05, max over channels) that says whether anything ever moved here.
// `valueQuantile` is the estimator, and it is NOT always the median. A median only
// recovers the background where the background is what the pixel shows MOST of the
// time — true under drifting particles, false under a mahjong board that sits full
// for most of a level. Where the occluder holds the majority, the background is
// still in the stack, just down in the low tail, and a low quantile finds it
// (every layer this game draws over the backdrop is brighter than it). That is a
// claim about the art, not a law, so it is calibrated: `calibrateQuantile` scores
// each candidate against the pixels the second state independently corroborates,
// and the chosen value plus its measured error go in the sidecar.
export function stackStats(samples, pixels, opts = {}) {
  const { agreeTol, lowQ, highQ, valueQuantile = 0.5 } = { ...PLATE_DEFAULTS, ...opts };
  const n = samples.length;
  if (!n) throw new Error("stackStats: empty sample stack");
  for (const s of samples)
    if (s.length !== pixels * 3)
      throw new Error(`stackStats: sample length ${s.length} != ${pixels * 3}`);
  const extra = opts.extraQuantiles ?? [];
  const median = new Uint8Array(pixels * 3);
  const alt = extra.map(() => new Uint8Array(pixels * 3));
  const range = new Uint8Array(pixels);
  const agree = new Uint16Array(pixels);
  const hist = new Uint16Array(256);
  for (let p = 0; p < pixels; p++) {
    let widest = 0;
    for (let c = 0; c < 3; c++) {
      hist.fill(0);
      const o = p * 3 + c;
      for (let f = 0; f < n; f++) hist[samples[f][o]]++;
      median[o] = quantileFromHistogram(hist, n, valueQuantile);
      for (let k = 0; k < extra.length; k++) alt[k][o] = quantileFromHistogram(hist, n, extra[k]);
      const spread = quantileFromHistogram(hist, n, highQ) - quantileFromHistogram(hist, n, lowQ);
      if (spread > widest) widest = spread;
    }
    range[p] = Math.min(255, widest);
    let hits = 0;
    for (let f = 0; f < n; f++) {
      const s = samples[f];
      const o = p * 3;
      if (
        Math.abs(s[o] - median[o]) <= agreeTol &&
        Math.abs(s[o + 1] - median[o + 1]) <= agreeTol &&
        Math.abs(s[o + 2] - median[o + 2]) <= agreeTol
      )
        hits++;
    }
    agree[p] = hits;
  }
  return { median, agree, range, frames: n, alt, altQuantiles: extra };
}

// Score each candidate estimator by how much of the frame a SECOND, independent
// screen state then corroborates. The winner is the one the other state agrees
// with most — a measurement, so the quantile is never just asserted.
export function calibrateQuantile(candidates, ref, pixels, opts = {}) {
  const { corroborateTol } = { ...PLATE_DEFAULTS, ...opts };
  return candidates.map(({ q, plane }) => {
    let hits = 0;
    let devSum = 0;
    for (let p = 0; p < pixels; p++) {
      const o = p * 3;
      const gap = channelGap(plane, ref, o);
      if (gap <= corroborateTol) {
        hits++;
        devSum += gap;
      }
    }
    return {
      q,
      corroboratedFraction: +(hits / pixels).toFixed(6),
      meanGapWhenCorroborated: hits ? +(devSum / hits).toFixed(3) : null,
    };
  });
}

const avg = (x, y) => (x + y + 1) >> 1;

// The second screen state may not be shown at the same brightness — here the
// level-complete screen is the SAME painted backdrop under a scrim, measurably
// ~0.85x. Comparing the two states raw would read that scrim as a disagreement
// everywhere. So fit the per-channel gain that carries `other` into `ref`'s tone
// space: the MEDIAN ratio over every pixel bright enough to have a stable ratio.
// Chrome is a minority of the frame, so the median ignores it. The fit is a
// measurement, it is recorded in the sidecar, and if it were wrong the
// corroboration rate would collapse — the number checks itself.
export function fitToneGain(ref, other, pixels, opts = {}) {
  const minLevel = opts.minLevel ?? 20;
  const gain = [];
  const samples = [];
  for (let c = 0; c < 3; c++) {
    const ratios = [];
    for (let p = 0; p < pixels; p++) {
      const o = p * 3 + c;
      if (ref[o] >= minLevel && other[o] >= 1) ratios.push(ref[o] / other[o]);
    }
    ratios.sort((a, b) => a - b);
    gain.push(ratios.length ? +ratios[ratios.length >> 1].toFixed(5) : 1);
    samples.push(ratios.length);
  }
  return { gain, samples, minLevel };
}

export function applyGain(v, g) {
  return Math.max(0, Math.min(255, Math.round(v * g)));
}

// Largest per-channel difference between two RGB triples at flat offset `o`.
export function channelGap(a, b, o) {
  return Math.max(
    Math.abs(a[o] - b[o]),
    Math.abs(a[o + 1] - b[o + 1]),
    Math.abs(a[o + 2] - b[o + 2]),
  );
}

export function lumaRgb(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

// The luma above which a value cannot be this backdrop. Measured, not chosen: the
// corroborated pixels are backdrop by two independent witnesses, so their luma
// distribution IS the backdrop's, and its top quantile plus a margin is the
// ceiling. A candidate brighter than anything the backdrop has ever been is chrome.
export function backdropCeiling(lumas, opts = {}) {
  const { ceilingQuantile = 0.999, ceilingMargin = 12 } = opts;
  if (!lumas.length) return Number.POSITIVE_INFINITY;
  const sorted = Float64Array.from(lumas).sort();
  const at = sorted[Math.min(sorted.length - 1, Math.floor(ceilingQuantile * (sorted.length - 1)))];
  return at + ceilingMargin;
}

// The whole decision, for one pixel, given both states' plates.
//
// Where the two states agree the pixel is settled. Where they disagree, exactly
// one of them is chrome, and the tie-break is the SAME property that made a low
// quantile the right estimator: every layer this game draws over the backdrop —
// tiles, HUD discs, the tray, the wordmark, the mascot, the score panel — is
// BRIGHTER than the backdrop. So the darker candidate is the exposed one.
// If even the darker candidate is brighter than the backdrop has ever measured
// (`ceiling`), both states were covered here and the pixel is UNRECOVERABLE.
export function decidePixel(a, b, gap, ceiling = Number.POSITIVE_INFINITY, opts = {}) {
  const { corroborateTol } = { ...PLATE_DEFAULTS, ...opts };
  if (gap <= corroborateTol) {
    const rgb = [0, 1, 2].map((i) => avg(a.rgb[i], b.rgb[i]));
    return { cls: "corroborated", rgb };
  }
  const la = lumaRgb(a.rgb[0], a.rgb[1], a.rgb[2]);
  const lb = lumaRgb(b.rgb[0], b.rgb[1], b.rgb[2]);
  const darker =
    la <= lb ? { cls: "a-only", rgb: a.rgb, l: la } : { cls: "b-only", rgb: b.rgb, l: lb };
  if (darker.l <= ceiling) return { cls: darker.cls, rgb: darker.rgb };
  return { cls: "conflict", rgb: null };
}

export function emptyCounts() {
  return Object.fromEntries(PIXEL_CLASSES.map((c) => [c, 0]));
}

// Coverage the way the director asked for it: what fraction is real, split by how
// strong the evidence is, and what fraction is honestly missing.
export function coverageSummary(counts, total) {
  const recovered = counts.corroborated + counts["a-only"] + counts["b-only"];
  const f = (v) => (total ? +(v / total).toFixed(6) : 0);
  return {
    totalPixels: total,
    counts: { ...counts },
    fractions: {
      corroborated: f(counts.corroborated),
      "a-only": f(counts["a-only"]),
      "b-only": f(counts["b-only"]),
      conflict: f(counts.conflict),
    },
    coverageFraction: f(recovered),
    corroboratedFraction: f(counts.corroborated),
    unrecoverableFraction: f(counts.conflict),
  };
}

// WHY a pixel is not corroborated, which is a different question from whether it
// is. Two causes need two different fixes from the director:
//   static furniture — every sample at that pixel was occluder, so no estimator
//     could ever have recovered it. Needs a fresh clip or another screen state.
//   under-sampled — the pixel simply had too few frames. Needs more frames.
// They are told apart by the temporal range: furniture never moved, so its range
// is flat. Sample counts are reported alongside so "under-sampled" can be ruled
// out by arithmetic rather than assumed.
export function diagnoseHoles(classes, rangeA, rangeB, pixels, opts = {}) {
  const { moveTol } = { ...PLATE_DEFAULTS, ...opts };
  const out = { notCorroborated: 0, staticInA: 0, staticInB: 0, staticInBoth: 0, movedInBoth: 0 };
  for (let p = 0; p < pixels; p++) {
    if (classes[p] === 0) continue;
    out.notCorroborated++;
    const a = rangeA[p] < moveTol;
    const b = rangeB[p] < moveTol;
    if (a) out.staticInA++;
    if (b) out.staticInB++;
    if (a && b) out.staticInBoth++;
    if (!a && !b) out.movedInBoth++;
  }
  return out;
}

// Row spans of unrecoverable pixels, so the report can NAME the missing regions
// ("the HUD bar", "the tray frame") instead of just quoting a percentage.
export function conflictBands(classes, width, height, minFraction = 0.02) {
  const bands = [];
  let run = null;
  for (let y = 0; y < height; y++) {
    let bad = 0;
    for (let x = 0; x < width; x++) if (classes[y * width + x] === 3) bad++;
    const frac = bad / width;
    if (frac >= minFraction) {
      if (!run) run = { y0: y, y1: y, peak: frac, sum: frac };
      else {
        run.y1 = y;
        run.peak = Math.max(run.peak, frac);
        run.sum += frac;
      }
    } else if (run) {
      bands.push(finishBand(run));
      run = null;
    }
  }
  if (run) bands.push(finishBand(run));
  return bands;
}

function finishBand(run) {
  const rows = run.y1 - run.y0 + 1;
  return {
    y0: run.y0,
    y1: run.y1,
    rows,
    peakRowFraction: +run.peak.toFixed(4),
    meanRowFraction: +(run.sum / rows).toFixed(4),
  };
}

