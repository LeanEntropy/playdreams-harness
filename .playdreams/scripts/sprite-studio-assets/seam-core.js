// The seam metric, in ONE place (spec §6.8). A loop's seam is the visible jump from the last frame
// back to the first: the mean absolute difference of alpha-premultiplied RGBA between them, 0..1.
// Pure and browser-safe — no DOM, no Node built-ins — so the server suggestion (sprite-studio-seam.mjs)
// and the picker's live readout (picker-seam.js) score identically off one definition, never two.

export const SEAM_GOOD_MAX = 0.05; // < 5% — a clean wrap
export const SEAM_VISIBLE_MAX = 0.12; // 5–12% — a visible but tolerable jump

// Two equal-length flat RGBA buffers -> mean per-channel absolute difference after premultiplying
// RGB by alpha/255 (alpha itself kept straight), normalised to 0..1. Premultiplication is why a
// pixel that only differs in transparency still registers: a fully-clear pixel contributes no colour.
export function premultipliedMad(a, b) {
  if (a.length !== b.length) throw new RangeError("seam frames differ in size");
  if (a.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    const aa = a[i + 3] / 255;
    const ba = b[i + 3] / 255;
    sum += Math.abs(a[i] * aa - b[i] * ba);
    sum += Math.abs(a[i + 1] * aa - b[i + 1] * ba);
    sum += Math.abs(a[i + 2] * aa - b[i + 2] * ba);
    sum += Math.abs(a[i + 3] - b[i + 3]);
  }
  return sum / a.length / 255;
}

// The advisory band for a 0..1 seam score, or null when there is nothing to grade (no score, or a
// non-number). Boundaries follow the spec exactly: 5% is already "visible", 12% is the top of it.
export function seamBand(score) {
  if (typeof score !== "number" || !(score >= 0)) return null;
  if (score < SEAM_GOOD_MAX) return "good";
  if (score <= SEAM_VISIBLE_MAX) return "visible";
  return "bad";
}
