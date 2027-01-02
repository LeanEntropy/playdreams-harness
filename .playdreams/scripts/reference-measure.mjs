// reference-measure — the pixel measurements `reference-compare.mjs` runs, identically, on the
// PINNED FOOTAGE FRAME and on the BUILD CAPTURE.
//
// WHY IT IS ITS OWN MODULE. Every number this file produces is computed by the SAME function on
// both images. Nothing about the reference is hardcoded here: the pin declares windows, families
// and tolerances, and the reference's own values are measured at run time from the pinned PNG. A
// measurement that ran differently on the two sides would be an assertion wearing a measurement's
// clothes, which is the failure this whole comparison exists to end.
//
// NO AGGREGATE SCORE LIVES HERE, BY SPECIFICATION (plan §5.2). Each measurement returns the thing
// it measured — edges, a cluster count, a pitch, a colour, an assignment — never a similarity
// number. `reference-compare.mjs` turns pairs of these into PASS/FAIL per invariant.
//
// THE PIXEL CLASSES ARE THE ONES ALREADY CALIBRATED ON THIS CORPUS. `backdrop-green` and
// `button-disc` are art-crop-audit's classes, verified there against every observed glyph ink;
// `tile-body` is widened from `mn >= 180` to "desaturated and above mid luma" for one measured
// reason: the build paints a permanent Color(0.7,0.7,0.7) scrim over every non-free tile (M§A.2),
// so a cream-only test would see 12 tiles where 42 are drawn and would report the tint as an
// absence rather than as the tint it is.

export const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

export const isBackdrop = (r, g, b) => {
  const mx = Math.max(r, g, b);
  return g === mx && g - Math.max(r, b) >= 6 && lum(r, g, b) <= 110;
};
export const isTileBody = (r, g, b) =>
  Math.max(r, g, b) - Math.min(r, g, b) <= 40 && lum(r, g, b) >= 120;
/**
 * A CONTROL DISC IS WARM AND DARK — and it is still a disc when it is drawn faded.
 *
 * `DISC_MIN_CHROMA` is the one number here that can silently encode a MINIMUM OPACITY, so it is
 * named and derived rather than tuned. A control rendered at reduced alpha is composited toward the
 * backdrop, and the backdrop is green: blending a brown disc toward it compresses `r - g` without
 * changing which channel leads. So a chroma floor set for full-opacity art quietly answers "is this
 * disc bright enough" when the question asked is "is this role rendered at all".
 *
 * Measured on this project's own capture, over the disc's warm-and-dark pixels:
 *   live gear      max r-g 62    1939 px clear a floor of 16
 *   live tool      max r-g 131   2772 px
 *   FADED chevron  max r-g 32     444 px at 16, and 1823 px at 8
 * The faded control is rendered at alpha 0.45 — a deliberate, honest state for a control whose
 * destination is unfilmed — and at a floor of 16 only 444 of its pixels survive, under the 800-px
 * component floor in `findDiscs`. It therefore vanished from the census entirely: not "dim", ABSENT.
 * A viewer looking at the screen sees five buttons; the census saw four.
 *
 * 8 sits below the faded control's 32 with margin and cannot reach the surfaces around it, because
 * the two structural guards do that work and neither is relaxed: the backdrop and the tray glow are
 * GREEN-led and fail `r === mx`, and the tile faces are bright and fail the luminance cap. The floor
 * only ever decided how faded a warm dark thing may be before it stops counting as present.
 */
export const DISC_MIN_CHROMA = 8;
export const isDisc = (r, g, b) => {
  const mx = Math.max(r, g, b);
  return r === mx && r - g >= DISC_MIN_CHROMA && r - g < 1.5 * (g - b) && lum(r, g, b) <= 150;
};

/**
 * An outline band is a stroke BRIGHTER than its window. THE VALUE IS SET WHERE THE MEASUREMENT
 * STOPS DEPENDING ON THE ANIMATION PHASE, not where it first works. The reference tray's glow
 * PULSES: over clip 2 frames 45-180 its top stroke peaks between +43.8 and +55.9 over the window
 * median, on a period of about 1.5s. Swept across that pulse, 40 reads the band as EMPTY at
 * frames 90-100 (the dim phase) and 20 drifts into the vignette at 103-247; 30 returns 110-241 on
 * every frame sampled. An earlier pin at frame 60 passed at 40 only because it sat near a pulse
 * peak — a threshold that works on the frame you happened to choose is the accident this
 * comparison exists to catch, so it is set from the sweep instead.
 */
export const OUTLINE_LUMA_OVER_MEDIAN = 30;
export const ROW_CONTENT_MIN = 0.02; // of the row's measurable width
export const CELL_OCCUPIED_MIN = 0.5; // of the cell's inner 90%
export const CELL_INNER = 0.05; // inset per side before sampling a cell
export const SIG_GRID = 8; // ink signature: 8x8 coverage over the ink bbox
export const SIG_MARGIN = 0.05; // best must beat runner-up by this, or the role is ambiguous

const px = (p, x, y) => {
  const o = (y * p.width + x) * 4;
  return [p.data[o], p.data[o + 1], p.data[o + 2]];
};
const inRects = (rects, x, y) =>
  rects.some((e) => x >= e.x && x < e.x + e.w && y >= e.y && y < e.y + e.h);

function medianLuma(p, y0, y1) {
  const v = [];
  for (let y = y0; y <= y1; y += 3)
    for (let x = 0; x < p.width; x += 3) v.push(lum(...px(p, x, y)));
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

/**
 * A BAND'S EDGES, inside a declared search window. `content` bands are filled (their pixels are
 * not the backdrop); `outline` bands are a bright stroke on the backdrop — the reference tray is
 * a green glow on green, which is backdrop by colour and only exists as luminance.
 *
 * `clipped` is a first-class result, not an inconvenience: content that runs past the window the
 * pinned frame declared is itself the discrepancy, and is reported as one rather than silently
 * truncated to the window edge.
 */
export function measureBand(p, band, exclusions = []) {
  const [y0, y1] = band.window;
  const base = band.detector === "outline" ? medianLuma(p, y0, y1) : 0;
  let top = null,
    bottom = null;
  for (let y = y0; y <= y1; y++) {
    let n = 0,
      tot = 0;
    for (let x = 0; x < p.width; x++) {
      if (inRects(exclusions, x, y)) continue;
      tot += 1;
      const [r, g, b] = px(p, x, y);
      const hit =
        band.detector === "outline"
          ? lum(r, g, b) - base >= OUTLINE_LUMA_OVER_MEDIAN
          : !isBackdrop(r, g, b);
      if (hit) n += 1;
    }
    if (tot && n / tot >= ROW_CONTENT_MIN) {
      if (top === null) top = y;
      bottom = y;
    }
  }
  return {
    name: band.name,
    detector: band.detector,
    window: band.window,
    top,
    bottom,
    clipped: top === y0 || bottom === y1,
    empty: top === null,
  };
}

/** class map over a row range: 2 = tile body, 1 = neither, 0 = backdrop. */
function classMap(p, y0, y1, exclusions) {
  const w = p.width,
    h = y1 - y0 + 1;
  const c = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++)
    for (let x = 0; x < w; x++) {
      if (inRects(exclusions, x, y)) continue;
      const [r, g, b] = px(p, x, y);
      c[(y - y0) * w + x] = isTileBody(r, g, b) ? 2 : isBackdrop(r, g, b) ? 0 : 1;
    }
  return { c, w, h, yOff: y0 };
}

const modal = (a) => {
  const m = new Map();
  for (const v of a) m.set(v, (m.get(v) ?? 0) + 1);
  const s = [...m].sort((x, y) => y[1] - x[1]);
  return s.length ? { value: s[0][0], votes: s[0][1], distinct: s.length } : null;
};

/**
 * PITCH FROM TILE EDGES THAT HAVE BACKDROP BEHIND THEM. A tile's own glyph splits the body mask,
 * and a cap tile's top edge sits on the tile beneath it — both would poison a naive run-length
 * pitch. So an edge counts only where the gap it crosses CONTAINS BACKDROP: that is exactly the
 * difference between "the next tile" and "the ink on this one" or "the tile under this one".
 *
 * Corroboration, not calibration: run on the pinned clip-2 frame this returns 114 x 138, against
 * the 114 x 139 measured independently by hand off the same level in M§A.1.
 */
export function measurePitch(K, box, axis) {
  const deltas = [];
  const [a0, a1] = axis === "x" ? [box.y0, box.y1] : [box.x0, box.x1];
  // Start the scan 3px OUTSIDE the mask bbox: the first tile's leading edge has no gap in front
  // of it when the scan begins exactly on it, so it would never register and the first true pitch
  // step would be lost. On a board with few rows that single miss can carry the modal answer.
  const [b0, b1] =
    axis === "x"
      ? [Math.max(0, box.x0 - 3), Math.min(K.w - 1, box.x1 + 3)]
      : [Math.max(K.yOff, box.y0 - 3), Math.min(K.yOff + K.h - 1, box.y1 + 3)];
  for (let a = a0; a <= a1; a += 2) {
    const first = axis === "x" ? (a - K.yOff) * K.w + b0 : (b0 - K.yOff) * K.w + a;
    // A scan that opens ON the mask is opening on a tile's leading edge — there is no room left
    // for a gap in front of it. Seed `last` there rather than discard it.
    let last = K.c[first] === 2 ? b0 : -1,
      gap = 0,
      sawBackdrop = false;
    for (let b = b0; b <= b1; b++) {
      const i = axis === "x" ? (a - K.yOff) * K.w + b : (b - K.yOff) * K.w + a;
      if (K.c[i] === 2) {
        if (gap >= 2 && sawBackdrop) {
          if (last >= 0) deltas.push(b - last);
          last = b;
        }
        gap = 0;
        sawBackdrop = false;
      } else {
        gap += 1;
        if (K.c[i] === 0) sawBackdrop = true;
      }
    }
  }
  return modal(deltas.filter((d) => d >= 30 && d <= 300));
}

/**
 * THE BOARD AS OCCUPIED CELLS, NOT AS PIXELS. Pixel connectivity answers the wrong question: the
 * build draws 42 tiles with a few px of backdrop between them, which is 42 pixel components and
 * one board; the reference draws four separated clusters whose tiles abut, which is four. The
 * cell lattice — origin at the mask bbox, step at the measured pitch — is the level's own grid,
 * and 4-connected components ON IT are what "cluster" means in this game.
 *
 * A cap resting at a half-tile offset lands inside cells its base already occupies, so a cluster's
 * cell count is a floor on its tile count and is reported as `cells`, never as `tiles`.
 */
export function measureBoard(p, boardBand, exclusions = []) {
  if (boardBand.empty) return { empty: true };
  const K = classMap(p, boardBand.top, boardBand.bottom, exclusions);
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < K.h; y++)
    for (let x = 0; x < K.w; x++)
      if (K.c[y * K.w + x] === 2) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return { empty: true };
  const box = { x0, y0: y0 + K.yOff, x1, y1: y1 + K.yOff };
  const pitchX = measurePitch(K, box, "x");
  const pitchY = measurePitch(K, box, "y");
  if (!pitchX || !pitchY) return { bbox: box, pitchX, pitchY, noPitch: true };

  const cols = Math.max(1, Math.round((box.x1 - box.x0 + 1) / pitchX.value));
  const rows = Math.max(1, Math.round((box.y1 - box.y0 + 1) / pitchY.value));
  const cw = (box.x1 - box.x0 + 1) / cols,
    ch = (box.y1 - box.y0 + 1) / rows;
  const occ = new Uint8Array(cols * rows);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      // Sample the cell inset by CELL_INNER a side, not its middle: a tile's own glyph occupies
      // the middle, so a centre-weighted sample reads a painted tile as an empty cell.
      const sx = box.x0 + cw * (i + CELL_INNER),
        ex = box.x0 + cw * (i + 1 - CELL_INNER);
      const sy = box.y0 + ch * (j + CELL_INNER),
        ey = box.y0 + ch * (j + 1 - CELL_INNER);
      let n = 0,
        tot = 0;
      for (let y = Math.round(sy); y < Math.round(ey); y++)
        for (let x = Math.round(sx); x < Math.round(ex); x++) {
          tot += 1;
          if (K.c[(y - K.yOff) * K.w + x] === 2) n += 1;
        }
      occ[j * cols + i] = tot && n / tot >= CELL_OCCUPIED_MIN ? 1 : 0;
    }
  // 4-connected components over the cell lattice
  const label = new Int32Array(cols * rows).fill(-1);
  const clusters = [];
  for (let s = 0; s < cols * rows; s++) {
    if (!occ[s] || label[s] >= 0) continue;
    const id = clusters.length,
      stack = [s];
    label[s] = id;
    let cells = 0,
      ci0 = cols,
      cj0 = rows,
      ci1 = -1,
      cj1 = -1;
    while (stack.length) {
      const t = stack.pop();
      const i = t % cols,
        j = (t / cols) | 0;
      cells += 1;
      if (i < ci0) ci0 = i;
      if (i > ci1) ci1 = i;
      if (j < cj0) cj0 = j;
      if (j > cj1) cj1 = j;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const ni = i + di,
          nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const u = nj * cols + ni;
        if (occ[u] && label[u] < 0) {
          label[u] = id;
          stack.push(u);
        }
      }
    }
    clusters.push({
      cells,
      cellBox: { i0: ci0, j0: cj0, i1: ci1, j1: cj1 },
      bbox: {
        x0: Math.round(box.x0 + cw * ci0),
        y0: Math.round(box.y0 + ch * cj0),
        x1: Math.round(box.x0 + cw * (ci1 + 1)) - 1,
        y1: Math.round(box.y0 + ch * (cj1 + 1)) - 1,
      },
    });
  }
  clusters.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  return {
    bbox: box,
    lattice: { cols, rows, cellW: +cw.toFixed(2), cellH: +ch.toFixed(2) },
    pitch: { x: pitchX.value, y: pitchY.value },
    aspect: +(pitchX.value / pitchY.value).toFixed(4),
    occupiedCells: clusters.reduce((n, c) => n + c.cells, 0),
    clusterCount: clusters.length,
    clusters,
  };
}

/** RGB -> HSL, hue in degrees, s and l in 0..1. */
export function rgbToHsl(r, g, b) {
  const R = r / 255,
    G = g / 255,
    B = b / 255;
  const mx = Math.max(R, G, B),
    mn = Math.min(R, G, B),
    d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === R) h = ((G - B) / d) % 6;
    else if (mx === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const l = (mx + mn) / 2;
  return {
    h: +h.toFixed(1),
    s: +(d ? d / (1 - Math.abs(2 * l - 1)) : 0).toFixed(3),
    l: +l.toFixed(3),
  };
}

/**
 * THE DOMINANT COLOUR OF A DECLARED FAMILY — the mean of the most populated 16-level RGB bin among
 * the pixels of that family's class. A mean over the whole class would drift with a vignette or a
 * highlight; the modal bin is the colour the surface actually is.
 */
export function measurePaletteFamily(p, family, region, exclusions = []) {
  const test = family.class === "backdrop" ? isBackdrop : isTileBody;
  const bins = new Map();
  for (let y = region.y0; y <= region.y1; y++)
    for (let x = 0; x < p.width; x++) {
      if (inRects(exclusions, x, y)) continue;
      const [r, g, b] = px(p, x, y);
      if (!test(r, g, b)) continue;
      const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const e = bins.get(k) ?? [0, 0, 0, 0];
      e[0] += r;
      e[1] += g;
      e[2] += b;
      e[3] += 1;
      bins.set(k, e);
    }
  if (!bins.size) return { id: family.id, empty: true };
  const [, best] = [...bins].sort((a, b) => b[1][3] - a[1][3])[0];
  const rgb = [
    Math.round(best[0] / best[3]),
    Math.round(best[1] / best[3]),
    Math.round(best[2] / best[3]),
  ];
  return { id: family.id, rgb, hsl: rgbToHsl(...rgb), pixels: best[3] };
}

/**
 * THE BOTTOM-BAR AND HUD CONTROL DISCS, found rather than declared. Their positions are the one
 * thing a build genuinely owns, so declaring them from the reference would test the layout twice
 * and the icons never. The pin declares only WHICH ROLE sits where, left to right.
 */
export function findDiscs(p, boardBand, exclusions = []) {
  const w = p.width,
    h = p.height;
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    if (!boardBand.empty && y >= boardBand.top && y <= boardBand.bottom) continue;
    for (let x = 0; x < w; x++) {
      if (inRects(exclusions, x, y)) continue;
      if (isDisc(...px(p, x, y))) m[y * w + x] = 1;
    }
  }
  const seen = new Uint8Array(w * h);
  const out = [];
  for (let i = 0; i < w * h; i++) {
    if (!m[i] || seen[i]) continue;
    const stack = [i];
    seen[i] = 1;
    let n = 0,
      x0 = w,
      y0 = h,
      x1 = -1,
      y1 = -1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % w,
        y = (j / w) | 0;
      n += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = x + dx,
          ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (m[k] && !seen[k]) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    const bw = x1 - x0 + 1,
      bh = y1 - y0 + 1;
    if (n >= 800 && bw >= 30 && bh >= 30 && Math.abs(bw - bh) <= 0.35 * Math.max(bw, bh))
      out.push({ x: x0, y: y0, w: bw, h: bh, cx: x0 + bw / 2, cy: y0 + bh / 2, area: n });
  }
  return out;
}

/**
 * 8x8 ink-coverage grid over the ink's own bbox — scale-free per axis, so a rendered icon and its
 * source file are comparable without either being resampled to the other, and a control whose art
 * is inset differently still resolves.
 *
 * ITS HONEST LIMIT: normalising each axis independently discards the ink's ASPECT, so a shape and
 * its 90-degree rotation carry the same signature. That is a real hole and it is the price of the
 * property that matters more here — the rendered glyph is clipped by the control's inscribed
 * circle while the source file is not, and on the measured corpus that changes the ink aspect by
 * as much as 40% (a shuffle icon reads 16x25 rendered against 35x33 on disk). Preserving aspect
 * was tried and misresolves that icon; per-axis normalisation resolves all five.
 */
export function inkSignature(isInk, x0, y0, w, h) {
  let a0 = w,
    b0 = h,
    a1 = -1,
    b1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (isInk(x0 + x, y0 + y)) {
        if (x < a0) a0 = x;
        if (x > a1) a1 = x;
        if (y < b0) b0 = y;
        if (y > b1) b1 = y;
      }
  if (a1 < 0) return null;
  const bw = a1 - a0 + 1,
    bh = b1 - b0 + 1;
  const hit = new Float64Array(SIG_GRID * SIG_GRID),
    tot = new Float64Array(SIG_GRID * SIG_GRID);
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      const cx = Math.min(SIG_GRID - 1, ((x * SIG_GRID) / bw) | 0);
      const cy = Math.min(SIG_GRID - 1, ((y * SIG_GRID) / bh) | 0);
      tot[cy * SIG_GRID + cx] += 1;
      if (isInk(x0 + a0 + x, y0 + b0 + y)) hit[cy * SIG_GRID + cx] += 1;
    }
  const sig = new Float64Array(SIG_GRID * SIG_GRID);
  for (let i = 0; i < sig.length; i++) sig[i] = tot[i] ? hit[i] / tot[i] : 0;
  return { sig, inkBox: `${bw}x${bh}` };
}

export const sigDistance = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
};

/** The ink a disc carries: everything inside its inscribed circle that is not the disc itself.
 *  The circle is what keeps a corner-mounted count badge out of the glyph's signature. */
/**
 * HOW STRONGLY A DISC IS DRAWN, as its 90th-percentile warm chroma (`r - g`).
 *
 * Used to tell a control rendered at reduced opacity from one drawn normally, WITHOUT an absolute
 * threshold: opacity scales chroma, so the answer only means anything relative to the other discs in
 * the same capture. On this project's own build the four live discs all read 60 and the faded one
 * reads 20 — a third, matching its 0.45 alpha over a green backdrop.
 *
 * THE COUNT BADGE IS EXCLUDED. It is a saturated red sitting ON the disc, and at `r - g` of 131 it
 * doubles the reading for any control that carries one — which is how a first attempt at this
 * measured the bottom-bar tools at 131 and the badge-less HUD buttons at 62, and nearly concluded
 * the gear was faded when it was simply not wearing a badge.
 */
export function discChroma(p, d) {
  const vals = [];
  for (let y = d.y; y < d.y + d.h; y++)
    for (let x = d.x; x < d.x + d.w; x++) {
      const [r, g, b] = px(p, x, y);
      if (Math.max(r, g, b) !== r) continue;
      if (lum(r, g, b) > 150) continue;
      if (r - g >= 70 && g <= 110) continue; // the count badge, not the disc
      vals.push(r - g);
    }
  if (!vals.length) return 0;
  vals.sort((a, b) => b - a);
  return vals[Math.floor(vals.length * 0.1)];
}

export function discInkSignature(p, d) {
  const rad = 0.45 * Math.min(d.w, d.h),
    cx = d.cx,
    cy = d.cy;
  const isInk = (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad && !isDisc(...px(p, x, y));
  return inkSignature(isInk, d.x, d.y, d.w, d.h);
}
