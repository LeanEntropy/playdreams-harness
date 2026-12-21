// Spec §5.9 — the canonical per-character canvas and BAKED registration. The anchor action's median
// ground contact and body height define ONE canvas for the whole character; every action's frames are
// scaled (by body-height ratio) and translated (so the action's own anchor lands on the shared anchor)
// onto that canvas before packing. The result: `canvas` and `pivot` are IDENTICAL across a character's
// actions, so idle and walk sit on the same foot line with no engine-side transform (registration is
// in the pixels, not metadata). Registration is never carried as an offset a consumer must apply.
//
// Pure pixel arithmetic here; the disk/doc orchestration is normalizeForSheet, called from buildSheet
// inside the store transaction. `measureCanvas`/`pivotOf` (the single-action measurement) stay in
// sprite-studio-normalize.mjs; this module composes them into the cross-action case.
import { bodyBox, feetCentroid } from "./jen-frames-register.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { anchorTypeFor, CANVAS_RECIPE_VERSION, measureCanvas } from "./sprite-studio-normalize.mjs";

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Nearest-neighbour scale of an RGBA frame by a positive factor. Nearest-neighbour (not bilinear) is
// deliberate: the pipeline snaps to a palette, and any blend would invent colours off it. Output dims
// are the rounded scaled dims; a factor of exactly 1 returns the frame's own buffer untouched.
export function scaleNearest(frame, factor) {
  if (!(factor > 0)) throw new StoreError("BAD_FIELD", "scale factor must be positive");
  if (factor === 1) return frame;
  const w = Math.max(1, Math.round(frame.width * factor));
  const h = Math.max(1, Math.round(frame.height * factor));
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(frame.height - 1, Math.floor(y / factor));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(frame.width - 1, Math.floor(x / factor));
      frame.data.copy(
        data,
        (y * w + x) * 4,
        (sy * frame.width + sx) * 4,
        (sy * frame.width + sx) * 4 + 4,
      );
    }
  }
  return { data, width: w, height: h };
}

// Composite a frame onto a fresh transparent `width`x`height` buffer at integer (dx, dy). A pixel that
// falls outside the canvas is dropped ONLY if it is fully transparent; an OPAQUE pixel that would be
// cut throws CANVAS_OVERFLOW — the canvas is never silently cropped through content (spec §5.9).
export function compositeOnto({ width, height }, frame, dx, dy) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < frame.height; y++) {
    const ty = dy + y;
    for (let x = 0; x < frame.width; x++) {
      const tx = dx + x;
      const from = (y * frame.width + x) * 4;
      if (tx < 0 || ty < 0 || tx >= width || ty >= height) {
        if (frame.data[from + 3] !== 0)
          throw new StoreError(
            "CANVAS_OVERFLOW",
            "an action's content does not fit the character canvas; re-anchor to the larger-framed action with the store's set-anchor verb, then rebuild",
          );
        continue;
      }
      frame.data.copy(data, (ty * width + tx) * 4, from, from + 4);
    }
  }
  return { data, width, height };
}

// The frames an action is MEASURED from: its own `registrationFrame` source index if the owner chose
// one (spec §4.3/§5.9 — an attack that opens airborne registers from a planted frame), else every cell.
function measurementCells(cells, sourceFrames, registrationFrame) {
  if (registrationFrame == null) return cells;
  const i = sourceFrames.indexOf(registrationFrame);
  if (i < 0)
    throw new StoreError(
      "BAD_FIELD",
      `registrationFrame ${registrationFrame} is not one of this action's selected source frames`,
    );
  return [cells[i]];
}

// Scale + translate one action's cells onto the SHARED canvas so its own anchor lands on the shared
// anchor (or on registrationOverride, in canvas pixels, when the owner set one). Returns the baked
// cells (all exactly sharedCanvas.width x height) plus the measurement, for provenance. The anchor
// action against its OWN shared canvas is the IDENTITY case and returns its cells untouched, which is
// what keeps a single-action character (and the anchor of a multi-action one) byte-identical.
export function normalizeAction({
  cells,
  sharedCanvas,
  sourceFrames,
  registrationOverride = null,
  registrationFrame = null,
}) {
  const measured = measureCanvas(measurementCells(cells, sourceFrames, registrationFrame), {
    anchorType: sharedCanvas.anchorType,
  });
  const scale = sharedCanvas.bodyHeightPx / measured.bodyHeightPx;
  const target = registrationOverride ?? { x: sharedCanvas.anchorX, y: sharedCanvas.anchorY };
  const dx = Math.round(target.x - measured.anchorX * scale);
  const dy = Math.round(target.y - measured.anchorY * scale);
  const identity =
    scale === 1 &&
    dx === 0 &&
    dy === 0 &&
    cells[0].width === sharedCanvas.width &&
    cells[0].height === sharedCanvas.height;
  const baked = identity
    ? cells
    : cells.map((c) => compositeOnto(sharedCanvas, scaleNearest(c, scale), dx, dy));
  return { cells: baked, scale, offset: { x: dx, y: dy }, measured, identity };
}

// The doc-facing shapes for the anchor's persisted canvas (§4.3 `canvas`) and registration
// (§4.3 `registration`). `measurement` is UI/provenance only — never hashed — so a simple record.
export function anchorCanvasDoc(measured) {
  return {
    width: measured.width,
    height: measured.height,
    anchorType: measured.anchorType,
    anchorX: measured.anchorX,
    anchorY: measured.anchorY,
    pixelScaleBasis: "body-height",
    bodyHeightPx: measured.bodyHeightPx,
    recipeVersion: measured.recipeVersion,
  };
}

export function anchorRegistrationDoc({ anchorAction, anchorTake, cells, anchorType, measured }) {
  const boxes = cells.map((c) => bodyBox(c)).filter(Boolean);
  const feet = cells.map((c) => feetCentroid(c)).filter(Boolean);
  const heights = boxes.map((b) => b.height);
  const grounds = anchorType === "center" ? [] : feet.map((f) => f.y);
  const mad = (xs, c) =>
    xs.length ? Math.round(median(xs.map((x) => Math.abs(x - c))) * 10) / 10 : 0;
  return {
    anchorAction,
    anchorTake,
    anchorRefImageId: null,
    measurement: {
      method: anchorType === "center" ? "content-centroid" : "median-ground-contact",
      frameCount: cells.length,
      groundY: measured.anchorY,
      groundYMad: mad(grounds, measured.anchorY),
      bodyHeightPx: measured.bodyHeightPx,
      bodyHeightMad: mad(heights, measured.bodyHeightPx),
      confidence: "high",
    },
  };
}

// Reconstruct the in-build shared-canvas shape (what measureCanvas returns, and what canvasHash is
// taken over) from the persisted doc.canvas. Returns null if the anchor's canvas is not yet set. This
// is the ONE place the doc form and the recipe form are bridged, so buildSheet and readSheet agree on
// the hash: readSheet recomputes hashRecipe(sharedCanvasFromDoc(doc.canvas)) and compares it to a
// non-anchor's frozen normalized.canvasRecipe — a re-packed anchor that MOVED the canvas then reads
// stale on every dependent action (the cross-action staleness edge §5.9 needs).
export function sharedCanvasFromDoc(c) {
  if (!c || c.width == null || c.height == null || c.anchorX == null || c.bodyHeightPx == null)
    return null;
  return {
    width: c.width,
    height: c.height,
    anchorType: c.anchorType,
    anchorX: c.anchorX,
    anchorY: c.anchorY,
    bodyHeightPx: c.bodyHeightPx,
    recipeVersion: c.recipeVersion ?? CANVAS_RECIPE_VERSION,
  };
}

// The character's ONE shared canvas for this build. If no anchor is chosen yet, OR the action being
// built IS the anchor, the anchor is (re)measured from these cells and the doc canvas/registration are
// returned to persist. Otherwise the shared canvas is read from the doc — and if the anchor has never
// been packed (canvas.width still null) the build fails closed rather than aligning to nothing.
export function resolveSharedCanvas(draft, actionId, { cells, takeId }) {
  const anchorType = anchorTypeFor(draft.kind);
  const chosen = draft.registration?.anchorAction ?? null;
  const isAnchor = chosen === null || chosen === actionId;
  if (isAnchor) {
    const measured = measureCanvas(cells, { anchorType });
    return {
      isAnchor: true,
      anchorActionId: actionId,
      sharedCanvas: measured,
      docCanvas: anchorCanvasDoc(measured),
      docRegistration: anchorRegistrationDoc({
        anchorAction: actionId,
        anchorTake: takeId,
        cells,
        anchorType,
        measured,
      }),
    };
  }
  const sharedCanvas = sharedCanvasFromDoc(draft.canvas);
  if (!sharedCanvas)
    throw new StoreError(
      "ANCHOR_NOT_PACKED",
      `pack the anchor action "${chosen}" before packing "${actionId}" — its canvas defines the shared one`,
    );
  return { isAnchor: false, anchorActionId: chosen, sharedCanvas };
}
