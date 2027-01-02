#!/usr/bin/env node
// Local-detail measurement for a full-screen plate: is this asset as textured as the reference, or
// has something flattened it? Used by art-crop-audit.mjs --family <f> --smoothness.
//
// THE DEFECT IT EXISTS FOR. The first proof build's backdrop was a temporal-quantile plate whose
// unexposed holes were filled with the plate's own median colour, so roughly two thirds of the file
// is one flat fill and the boundaries between real and filled pixels read as rectangular ghosts of
// the tray, board, bottom bar and button discs. Flat-by-construction regions are what this measures.
//
// THE METRIC is mean |Laplacian| of luma — higher means more local detail — computed per PATCH, not
// once over the whole image. Per-patch matters: a plate is a smooth gradient in the middle and
// textured at its painted edges, so a single whole-image mean averages the two together and a
// half-invented plate lands on the same number as a real one.
//
// A CORRECTION TO THE FIGURES THIS CHECK WAS SPECIFIED FROM. The 2026-08-09 visual-comparison
// report (§B.1) quoted reference values of 3.76 / 4.31 / 9.33 against the build's 0.82 and called
// the build "2-11x smoother". Re-measured: a patch at those same coordinates in the same still
// reads 10.01, and an independent mp4 decode of the same instant reads 10.08 — so it is not a
// pipeline artefact, those patches simply CONTAINED TILES. Sampled properly (195 bare 200x200
// patches found across 162 stills by a test for non-plate pixels rather than by eye), genuinely
// bare reference backdrop measures min 0.28, p05 0.47, median 2.33, max 5.27. The real separation
// is therefore much narrower than §B.1 claimed, and it lives in the LOW TAIL rather than the mean:
// no bare reference patch is flat, while an invented region is flat by construction.
export const PATCH = 200;
export const STRIDE = 100;
// p05 of the 195 bare reference patches. The frozen ghosted plate has patches at 0.11.
export const FLOOR = 0.47;
// max of the same set, applied to the MEDIAN so one noisy corner cannot fail an otherwise sane
// plate. Guards the other direction: an asset that is pure noise is not a backdrop either.
export const CEILING = 5.27;

const lum = (d, o) => 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];

/** Mean |Laplacian| of luma over one patch. The patch must sit fully inside the image. */
export function patchDetail({ width: w, data }, x0, y0, size = PATCH) {
  let sum = 0,
    n = 0;
  for (let y = y0 + 1; y < y0 + size - 1; y++)
    for (let x = x0 + 1; x < x0 + size - 1; x++) {
      const o = (y * w + x) * 4;
      sum += Math.abs(
        4 * lum(data, o) -
          lum(data, o - 4) -
          lum(data, o + 4) -
          lum(data, o - w * 4) -
          lum(data, o + w * 4),
      );
      n += 1;
    }
  return n ? sum / n : 0;
}

/** Every patch's detail value, plus the quantiles the verdict is read from. */
export function detailProfile(png, { patch = PATCH, stride = STRIDE } = {}) {
  if (png.width < patch || png.height < patch)
    return { tooSmall: true, patch, values: [], count: 0 };
  const values = [];
  for (let y = 0; y + patch <= png.height; y += stride)
    for (let x = 0; x + patch <= png.width; x += stride) values.push(patchDetail(png, x, y, patch));
  values.sort((a, b) => a - b);
  const q = (t) => values[Math.min(values.length - 1, Math.floor(t * values.length))];
  return {
    tooSmall: false,
    patch,
    count: values.length,
    values,
    min: values[0],
    p25: q(0.25),
    median: q(0.5),
    p75: q(0.75),
    max: values.at(-1),
  };
}

/**
 * The verdict for one plate. `flat` is the count of patches under the floor — the median-fill
 * signature — and it is what fires on the frozen asset.
 */
export function smoothnessVerdict(png, { floor = FLOOR, ceiling = CEILING, ...opts } = {}) {
  const p = detailProfile(png, opts);
  if (p.tooSmall)
    return {
      ...p,
      ok: null,
      reason: `smaller than one ${p.patch}px patch — not a full-screen plate`,
    };
  const flat = p.values.filter((v) => v < floor).length;
  const ok = flat === 0 && p.median <= ceiling;
  return {
    ...p,
    floor,
    ceiling,
    flat,
    ok,
    reason: flat
      ? `${flat} of ${p.count} patches are flatter than any bare reference patch (< ${floor})`
      : p.median > ceiling
        ? `median detail ${p.median.toFixed(2)} is above the reference ceiling ${ceiling}`
        : "in band",
  };
}
