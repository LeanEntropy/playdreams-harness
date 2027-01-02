// jen-asset-qa-glyph — the glyph silhouette gate (I345): compare a candidate glyph's ink against the
// approved master. Both are cropped to their ink bounds and the candidate is resampled (nearest
// neighbour) onto the master's ink box, so position and scale do not count, only shape and weight.
//   iou      = |cand ∩ master| / |cand ∪ master|   (shape: dots merged, missing or moved)
//   inkRatio = cand ink / master ink               (weight: too heavy, too thin)
// Pure; no fs.

// Heuristic defaults, not measured from a real glyph corpus — override per run (see
// _image-generation.md). A faithful re-render keeps IoU near 1; anti-aliasing costs a few points.
export const GLYPH_MIN_IOU = 0.8;
export const GLYPH_INK_TOL = 0.2;
const ALPHA_CUT = 128;
const BG_DIST = 96;

// Ink mask: alpha >= 128 when the image has any transparency; otherwise any pixel further than
// BG_DIST (RGB distance) from the top-left pixel, the assumed paper colour.
export function inkMask({ width, height, data }) {
  const mask = new Uint8Array(width * height);
  let hasAlpha = false;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) hasAlpha = true;
  const [r0, g0, b0] = [data[0], data[1], data[2]];
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    mask[p] = hasAlpha
      ? data[i + 3] >= ALPHA_CUT
        ? 1
        : 0
      : Math.hypot(data[i] - r0, data[i + 1] - g0, data[i + 2] - b0) > BG_DIST
        ? 1
        : 0;
  }
  return mask;
}

function inkBox(mask, width) {
  let [minX, minY, maxX, maxY, n] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, -1, -1, 0];
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = p % width;
    const y = (p - x) / width;
    n++;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return n ? { minX, minY, w: maxX - minX + 1, h: maxY - minY + 1, n } : null;
}

// { iou, inkRatio } of `candidate` against `master`; null when either has no ink (ungradeable).
export function glyphCompare(candidate, master) {
  const cm = inkMask(candidate);
  const mm = inkMask(master);
  const cb = inkBox(cm, candidate.width);
  const mb = inkBox(mm, master.width);
  if (!cb || !mb) return null;
  let inter = 0;
  let union = 0;
  let cand = 0;
  for (let y = 0; y < mb.h; y++)
    for (let x = 0; x < mb.w; x++) {
      const cx = cb.minX + Math.min(cb.w - 1, Math.floor(((x + 0.5) * cb.w) / mb.w));
      const cy = cb.minY + Math.min(cb.h - 1, Math.floor(((y + 0.5) * cb.h) / mb.h));
      const c = cm[cy * candidate.width + cx];
      const m = mm[(mb.minY + y) * master.width + mb.minX + x];
      cand += c;
      if (c && m) inter++;
      if (c || m) union++;
    }
  const r = (v) => Math.round(v * 1e4) / 1e4;
  return { iou: r(inter / union), inkRatio: r(cand / mb.n) };
}

// Findings in the jen-asset-qa shape; [] when the glyph matches its master.
export function glyphFindings(
  img,
  master,
  { minIou = GLYPH_MIN_IOU, inkTol = GLYPH_INK_TOL } = {},
) {
  const g = glyphCompare(img, master);
  if (!g)
    return [{ severity: "fail", check: "glyph-ink", message: "the glyph has no ink to compare" }];
  const out = [];
  if (g.iou < minIou)
    out.push({
      severity: "fail",
      check: "glyph-iou",
      message: `silhouette IoU ${g.iou} vs the master < ${minIou}: dots merged, missing or moved`,
    });
  if (Math.abs(g.inkRatio - 1) > inkTol)
    out.push({
      severity: "fail",
      check: "glyph-ink",
      message: `ink area ${g.inkRatio}x the master's (tolerance ±${inkTol}): too ${g.inkRatio > 1 ? "heavy" : "thin"}`,
    });
  return out;
}
