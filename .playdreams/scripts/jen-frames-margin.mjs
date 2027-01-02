// Start-image margin check (I100). A video model animates the subject outward from its start
// frame — limbs swing, props extend, the body steps. A start image whose subject already crowds an
// edge yields a clip where the action leaves the frame, and a clipped limb or prop cannot be
// matted back. Require at least MIN_MARGIN empty space on EVERY side before spending a generation.
// "Empty" = transparent, or keyed out by the same magenta key the cleaner uses.
import { readFileSync } from "node:fs";
import { chromaKeyMagenta, DEFAULT_KEY } from "./jen-frames-matte.mjs";
import { decodePng } from "./png-codec.mjs";

export const MIN_MARGIN = 0.25;

// Pure: { margins: {left,right,top,bottom} as fractions of the side's dimension, ok, reason }.
export function startMargins(img, { minMargin = MIN_MARGIN, key = DEFAULT_KEY } = {}) {
  const { width, height } = img;
  const alpha = chromaKeyMagenta(img.data, key);
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (alpha[(y * width + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (x1 < 0) return { ok: false, margins: null, reason: "no subject found — the image is empty" };
  const margins = {
    left: x0 / width,
    right: (width - 1 - x1) / width,
    top: y0 / height,
    bottom: (height - 1 - y1) / height,
  };
  const tight = Object.entries(margins).filter(([, m]) => m < minMargin);
  const pct = (m) => `${Math.round(m * 100)}%`;
  const reason = tight.length
    ? `subject too close to the edge: ${tight.map(([s, m]) => `${s} ${pct(m)}`).join(", ")} ` +
      `(need >= ${pct(minMargin)} empty on every side so the motion stays in frame)`
    : `margins ok: ${Object.entries(margins)
        .map(([s, m]) => `${s} ${pct(m)}`)
        .join(", ")}`;
  return { ok: tight.length === 0, margins, reason };
}

export function checkStartImage(path, options = {}) {
  return { path, ...startMargins(decodePng(readFileSync(path)), options) };
}
