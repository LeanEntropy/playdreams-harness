// The minimum normalization a valid sheet needs (spec 5.9): one canvas every picked frame shares —
// the cleaner's per-clip crop guarantees it, and this refuses otherwise — and a pivot measured on the
// pixels with jen-frames-register.mjs: median foot contact for characters and props, median body
// centre for effects. Baking several actions onto one canvas is M5.
import { bodyBox, feetCentroid } from "./jen-frames-register.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export const CANVAS_RECIPE_VERSION = 1;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const anchorTypeFor = (kind) => (kind === "effect" ? "center" : "foot");

export function measureCanvas(frames, { anchorType = "foot" } = {}) {
  if (frames.length === 0) throw new StoreError("BAD_FIELD", "no frames to measure");
  const { width, height } = frames[0];
  for (const f of frames)
    if (f.width !== width || f.height !== height)
      throw new StoreError(
        "BAD_IMAGE",
        `every picked frame must share one canvas; found ${f.width}x${f.height} beside ${width}x${height}`,
      );
  const boxes = frames.map((f) => bodyBox(f)).filter(Boolean);
  if (boxes.length === 0)
    throw new StoreError("BAD_IMAGE", "the picked frames are fully transparent");
  const bodyHeightPx = Math.round(median(boxes.map((b) => b.height)));
  let anchorX;
  let anchorY;
  if (anchorType === "center") {
    anchorX = Math.round(median(boxes.map((b) => (b.minX + b.maxX + 1) / 2)));
    anchorY = Math.round(median(boxes.map((b) => (b.minY + b.maxY + 1) / 2)));
  } else {
    const feet = frames.map((f) => feetCentroid(f)).filter(Boolean);
    anchorX = Math.round(median(feet.map((p) => p.x)));
    anchorY = Math.round(median(boxes.map((b) => b.maxY + 1)));
  }
  return {
    width,
    height,
    anchorType,
    anchorX,
    anchorY,
    bodyHeightPx,
    recipeVersion: CANVAS_RECIPE_VERSION,
  };
}

export const pivotOf = (canvas) => ({
  x: Number((canvas.anchorX / canvas.width).toFixed(4)),
  y: Number((canvas.anchorY / canvas.height).toFixed(4)),
});
