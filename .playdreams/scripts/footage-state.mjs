// footage-state — the pure primitives that turn a video band into a FRAME-BY-FRAME
// OBSERVABLE STATE, which is the only thing rule inference is allowed to run on.
//
// Phase 1 answered "what components exist and what drives what". That is not enough
// to derive a RULE: a rule constrains TRANSITIONS, so you need the state at every
// instant, not a per-component activity rate. This module produces exactly that for
// a slotted region — how many items it holds, where each one sits, and what each one
// looks like — and nothing else. It does not decide what any of it means.
//
// Two things here are deliberately not assumed. The ITEM/BACKGROUND SPLIT is
// discovered per run from the band's own histograms, never a constant, and comes with
// the numbers that say whether the split is real. The GEOMETRY — item width, pitch,
// origin — is measured from the runs the footage actually shows: phase 1 read a
// capacity off a box a layout pass had drawn, and that box was 24px narrower than the
// content, which is exactly how a wrong capacity gets inherited by everything
// downstream.
//
// Pure and streaming-friendly: frames arrive one at a time and are discarded. RAW
// VIDEO NEVER ENTERS AN AGENT CONTEXT — callers get numbers.
import { luma } from "./footage-pixels.mjs";

// A normalized 0..1 box against a pixel size, rounded outward and clamped.
export function normToPx(box, { width, height }) {
  const x = Math.max(0, Math.floor(box.x * width));
  const y = Math.max(0, Math.floor(box.y * height));
  return {
    x,
    y,
    w: Math.max(1, Math.min(width - x, Math.ceil(box.w * width))),
    h: Math.max(1, Math.min(height - y, Math.ceil(box.h * height))),
  };
}

// Otsu's split of a 1-D sample, plus the separability that says whether the split is
// real. `separation` is between-class over total variance: near 1 the two
// populations are distinct (background vs item), near 0 there is one population and
// the "threshold" is an arbitrary cut through it.
export function otsu(values, bins = 64) {
  if (!values.length) return { ok: false, reason: "no samples" };
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi <= lo) return { ok: false, reason: "constant signal", threshold: lo, separation: 0 };
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo)) * bins))]++;
  const total = values.length;
  let sumAll = 0;
  for (let b = 0; b < bins; b++) sumAll += b * hist[b];
  let wB = 0;
  let sumB = 0;
  let best = -1;
  let bestB = 0;
  for (let b = 0; b < bins; b++) {
    wB += hist[b];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += b * hist[b];
    const between = (wB * wF * (sumB / wB - (sumAll - sumB) / wF) ** 2) / total ** 2;
    if (between > best) {
      best = between;
      bestB = b;
    }
  }
  const mean = sumAll / total;
  let varTotal = 0;
  for (let b = 0; b < bins; b++) varTotal += hist[b] * (b - mean) ** 2;
  varTotal /= total;
  // Separability alone does not say "two populations": measured here, a single
  // Gaussian scores 0.64 and a uniform spread 0.75, so a guard set on it lets a
  // one-population signal through as if it were bimodal. VALLEY DEPTH is the honest
  // test — how far the histogram dips at the chosen cut relative to the modes either
  // side. A real split has a floor between two hills; a single hill has none.
  let peakLow = 0;
  let peakHigh = 0;
  for (let b = 0; b <= bestB; b++) if (hist[b] > peakLow) peakLow = hist[b];
  for (let b = bestB + 1; b < bins; b++) if (hist[b] > peakHigh) peakHigh = hist[b];
  const shoulder = Math.min(peakLow, peakHigh);
  let floor = Infinity;
  for (let b = Math.max(0, bestB - 1); b <= Math.min(bins - 1, bestB + 1); b++)
    floor = Math.min(floor, hist[b]);
  return {
    ok: true,
    threshold: lo + ((bestB + 1) / bins) * (hi - lo),
    separation: varTotal > 0 ? best / varTotal : 0,
    valleyDepth: shoulder > 0 ? Math.max(0, 1 - floor / shoulder) : 0,
    lo,
    hi,
  };
}

// The ITEM/BACKGROUND threshold, in two stages. One Otsu pass over a whole band
// does not find the items: the background is most of the pixels and splits itself
// (dark backdrop vs lit panel), leaving the actual items — a bright minority — on
// the far side of a cut that ignores them. Measured on the reference clip a single
// pass returned 115 and swept in the panel glow and the side chrome; splitting the
// UPPER population again returns 175 and isolates the item faces. The second
// separation is what the caller should judge: it is the one that says whether items
// are distinguishable from everything lighter than the backdrop.
export function itemThreshold(values, bins = 64) {
  const first = otsu(values, bins);
  if (!first.ok) return first;
  const upper = values.filter((v) => v >= first.threshold);
  if (upper.length < 32) return { ...first, stage: 1 };
  const second = otsu(upper, bins);
  if (!second.ok || second.separation < first.separation * 0.5) return { ...first, stage: 1 };
  return { ...second, stage: 2, firstThreshold: first.threshold };
}

export function chroma(data, i) {
  const r = data[i];
  const g = data[i + 1];
  const b = data[i + 2];
  return Math.max(r, g, b) - Math.min(r, g, b);
}

// The ITEM-PIXEL mask: bright AND close to neutral. Brightness alone is not enough —
// a burst of light-coloured particles where an item just vanished is as bright as
// the item was, and a floating score readout is brighter still. Both were being
// counted as items, which inflated the occupancy and invented a fifth and sixth
// slot beyond the region's actual width. The chroma bound is measured the same way
// as the brightness one, from the footage's own distribution.
export function itemMask(frame, { y0, y1, lumaThr, chromaThr }) {
  const { width: W, height: H } = frame;
  const mask = new Uint8Array(W * H);
  const hi = Math.min(H, y1);
  for (let y = Math.max(0, y0); y < hi; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (luma(frame.data, i) >= lumaThr && chroma(frame.data, i) <= chromaThr) mask[y * W + x] = 1;
    }
  return mask;
}

// Bright-pixel count per row across the whole band, used once to discover the row
// window items occupy instead of guessing it.
export function brightRows(frame, threshold) {
  const { width: W, height: H } = frame;
  const rows = new Uint32Array(H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) if (luma(frame.data, (y * W + x) * 4) >= threshold) rows[y]++;
  return rows;
}

export function maskColumns(mask, width, height) {
  const cols = new Uint32Array(width);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) if (mask[y * width + x]) cols[x]++;
  return cols;
}

// How much of a candidate slot is item-coloured. On a real item this saturates near
// its face's coverage; on empty space and on animation debris it stays near zero,
// and the gap between the two is what makes occupancy decidable rather than tuned.
export function boxFill(mask, width, height, box) {
  let n = 0;
  let total = 0;
  for (let y = Math.max(0, box.y); y < Math.min(height, box.y + box.h); y++)
    for (let x = Math.max(0, box.x); x < Math.min(width, box.x + box.w); x++) {
      total++;
      if (mask[y * width + x]) n++;
    }
  return total ? n / total : 0;
}

// Contiguous runs of columns carrying content. `bridge` matters more than it looks:
// an item's own dark glyph cuts its column profile in half down the middle, so a run
// detector with no bridging reports one tile as three fragments and then discards
// them all for being too narrow.
export function contentRuns(cols, { need, minRun = 8, bridge = 6 }) {
  const runs = [];
  let start = -1;
  let gap = 0;
  for (let x = 0; x < cols.length; x++) {
    if (cols[x] >= need) {
      if (start < 0) start = x;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap > bridge) {
        const end = x - gap;
        if (end - start + 1 >= minRun) runs.push({ start, end });
        start = -1;
        gap = 0;
      }
    }
  }
  if (start >= 0) {
    const end = cols.length - 1 - gap;
    if (end - start + 1 >= minRun) runs.push({ start, end });
  }
  return runs;
}

export function modal(values, tol = 0) {
  const counts = new Map();
  for (const v of values) {
    const k = tol ? Math.round(v / tol) * tol : v;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let best = null;
  let n = 0;
  for (const [k, c] of counts) {
    if (c > n) {
      n = c;
      best = k;
    }
  }
  return { value: best, count: n, total: values.length };
}

// The packing geometry of a slotted region, measured from the runs the footage
// shows: item width, pitch between adjacent items, and the origin items pack
// against. Reported with its own support counts so a caller can see how thin the
// evidence for each number is.
export function packingGeometry(runsPerFrame, { pitchTol = 3 } = {}) {
  const widths = [];
  const deltas = [];
  const firsts = [];
  for (const runs of runsPerFrame) {
    if (!runs.length) continue;
    firsts.push(runs[0].start);
    for (const r of runs) widths.push(r.end - r.start + 1);
    for (let i = 1; i < runs.length; i++) deltas.push(runs[i].start - runs[i - 1].start);
  }
  if (widths.length < 10) return { ok: false, reason: `only ${widths.length} runs observed` };
  const w = modal(widths, 2);
  const p = modal(
    deltas.filter((d) => d > 0),
    pitchTol,
  );
  const x0 = modal(firsts, 2);
  const pitch = p.value ?? w.value;
  return {
    ok: Boolean(w.value && pitch && x0.value != null),
    itemWidth: w.value,
    itemWidthSupport: w.count,
    pitch,
    pitchSupport: p.count,
    x0: x0.value,
    x0Support: x0.count,
    x0Share: Number((x0.count / firsts.length).toFixed(3)),
    reason: null,
  };
}

export function indexBox(i, { x0, pitch, itemWidth }, { y0, y1 }, insetFrac = 0.12) {
  const inset = Math.round(itemWidth * insetFrac);
  return {
    x: x0 + i * pitch + inset,
    y: y0 + Math.round((y1 - y0) * 0.1),
    w: Math.max(1, itemWidth - 2 * inset),
    h: Math.max(1, Math.round((y1 - y0) * 0.8)),
  };
}

// An item's appearance as a small grid of mean RGB cells. Coarse on purpose: it must
// survive the shake and rescale of a screen recording while still telling two item
// faces apart, and a per-pixel comparison does neither.
export function cellDescriptor(frame, box, gx = 3, gy = 3) {
  const out = new Array(gx * gy * 3).fill(0);
  for (let cy = 0; cy < gy; cy++)
    for (let cx = 0; cx < gx; cx++) {
      const x0 = Math.max(0, box.x + Math.floor((cx * box.w) / gx));
      const x1 = Math.min(frame.width, box.x + Math.floor(((cx + 1) * box.w) / gx));
      const y0 = Math.max(0, box.y + Math.floor((cy * box.h) / gy));
      const y1 = Math.min(frame.height, box.y + Math.floor(((cy + 1) * box.h) / gy));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * frame.width + x) * 4;
          r += frame.data[i];
          g += frame.data[i + 1];
          b += frame.data[i + 2];
          n++;
        }
      const k = (cy * gx + cx) * 3;
      if (n) {
        out[k] = r / n;
        out[k + 1] = g / n;
        out[k + 2] = b / n;
      }
    }
  return out;
}
