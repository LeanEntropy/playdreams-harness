import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { decodePng } from "./png-codec.mjs";
import { greyboxFileNames } from "./slot-greybox.mjs";
import { loadSlots } from "./slots.mjs";

// Does a replacement asset actually conform to its slot? (plan v2 I3)
//
// The review's correction, adopted: identical canvas dimensions do NOT guarantee
// an unshifted game. Silhouette (content bounds), optical alignment (where the
// ink sits relative to the declared pivot), states, and duration must be checked
// too — and all of that is SEMANTIC. Engine packaging (atlas rects, .import
// metadata, compression) is generated, may change freely, and is reported
// separately so it can never fail a semantic contract.

export const DEFAULT_TOLERANCES = {
  contentBoundsPx: 1, // a silhouette may breathe by a pixel, not by a percent
  opticalAlignPx: 2, // ink centroid vs the declared pivot
  durationS: 0.02,
  alphaThreshold: 8, // below this an "opaque" pixel is really background
};

// Tight bounding box of pixels whose alpha exceeds the threshold. Returns null
// for a fully transparent image — which is a finding, not a bounds of 0,0,0,0.
export function measureAlphaBounds(
  { width, height, data },
  threshold = DEFAULT_TOLERANCES.alphaThreshold,
) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  let n = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= threshold) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      sumX += x;
      sumY += y;
      n += 1;
    }
  }
  if (n === 0) return null;
  return {
    bounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    centroid: { x: sumX / n, y: sumY / n },
    opaquePixels: n,
  };
}

// Godot convention: a centered Sprite2D's origin is the texture centre, so the
// pivot is expressed as an offset from it. Both directions exist so the round
// trip is testable rather than asserted.
export function godotPivotMetadata(slot) {
  const { w, h } = slot.canvas;
  return { centered: true, offset: [(0.5 - slot.pivot.x) * w, (0.5 - slot.pivot.y) * h] };
}
export function pivotFromGodotMetadata(meta, canvas) {
  return { x: 0.5 - meta.offset[0] / canvas.w, y: 0.5 - meta.offset[1] / canvas.h };
}

function checkGeometry(slot, measured, tol, semantic) {
  if (measured.width !== slot.canvas.w || measured.height !== slot.canvas.h) {
    semantic.push(
      `canvas ${measured.width}x${measured.height} != declared ${slot.canvas.w}x${slot.canvas.h}`,
    );
    return null; // every later comparison is in canvas coordinates; stop here
  }
  const m = measureAlphaBounds(measured, tol.alphaThreshold);
  if (!m) {
    semantic.push("asset is fully transparent — no content to validate");
    return null;
  }
  const want = slot.contentBounds;
  if (want) {
    for (const k of ["x", "y", "w", "h"]) {
      const d = Math.abs(m.bounds[k] - want[k]);
      if (d > tol.contentBoundsPx) {
        semantic.push(
          `contentBounds.${k} ${m.bounds[k]} != declared ${want[k]} (off by ${d}px, tolerance ${tol.contentBoundsPx}px) ` +
            `— matching canvas dimensions do not make this a drop-in replacement`,
        );
      }
    }
  }
  // Optical alignment: where the ink actually sits, against where the pivot says
  // the art hangs from. A silhouette can be in-bounds and still visibly off.
  const pivotPx = { x: slot.pivot.x * slot.canvas.w, y: slot.pivot.y * slot.canvas.h };
  const boundsCentre = { x: m.bounds.x + m.bounds.w / 2, y: m.bounds.y + m.bounds.h / 2 };
  if (slot.opticalAlign !== false) {
    for (const k of ["x", "y"]) {
      const d = Math.abs(boundsCentre[k] - pivotPx[k]);
      if (d > tol.opticalAlignPx + (slot.opticalAlignSlackPx ?? 0)) {
        semantic.push(
          `optical alignment: content centre ${k}=${boundsCentre[k].toFixed(1)} vs pivot ${k}=${pivotPx[k].toFixed(1)} (off by ${d.toFixed(1)}px)`,
        );
      }
    }
  }
  return m;
}

function checkRepresentation(slot, files, tol, semantic) {
  if (slot.representation === "frames") {
    const want = slot.frameCount ?? 1;
    if (files.length !== want) semantic.push(`frameCount ${files.length} != declared ${want}`);
  } else if (files.length !== 1) {
    // A tween/skeletal/shader slot has NO frame count to violate. Handing it a
    // frame sequence is a representation change, which is a first-class choice —
    // but it must be DECLARED, not smuggled in as extra files.
    semantic.push(
      `representation "${slot.representation}" expects one file but ${files.length} were supplied — ` +
        `switching to frame animation is allowed, but declare it (representation: "frames")`,
    );
  }
  if (slot.durationS !== undefined && slot.observedDurationS !== undefined) {
    const d = Math.abs(slot.observedDurationS - slot.durationS);
    if (d > tol.durationS)
      semantic.push(
        `duration ${slot.observedDurationS}s != declared ${slot.durationS}s (off by ${d.toFixed(3)}s)`,
      );
  }
}

// Pure. `assets` is [{ file, image }] with image = { width, height, data } RGBA.
export function evaluateReplacement(slot, assets, { tolerances = {}, packaging = {} } = {}) {
  const tol = { ...DEFAULT_TOLERANCES, ...tolerances };
  const semantic = [];
  const files = assets ?? [];
  if (!files.length)
    return { ok: false, slot: slot.id, semantic: ["no asset supplied"], packaging: [] };
  checkRepresentation(slot, files, tol, semantic);
  let measurement = null;
  for (const a of files) {
    const m = checkGeometry(slot, a.image, tol, semantic);
    if (!measurement) measurement = m;
  }
  // Packaging findings are INFORMATIONAL by construction: they are generated
  // artefacts and never gate the semantic contract.
  const packagingNotes = [];
  for (const [k, v] of Object.entries(packaging)) packagingNotes.push(`${k}: ${JSON.stringify(v)}`);
  return {
    ok: semantic.length === 0,
    slot: slot.id,
    semantic,
    packaging: packagingNotes,
    measurement,
  };
}

export function validateDir(doc, dir, { readFn = readFileSync, tolerances } = {}) {
  const results = [];
  for (const slot of doc.slots) {
    const assets = [];
    let missing = false;
    for (const name of greyboxFileNames(slot)) {
      try {
        assets.push({ file: name, image: decodePng(readFn(join(dir, name))) });
      } catch {
        missing = true;
      }
    }
    if (missing && !assets.length) {
      results.push({ ok: false, slot: slot.id, semantic: ["asset file missing"], packaging: [] });
      continue;
    }
    results.push(evaluateReplacement(slot, assets, { tolerances }));
  }
  return { ok: results.every((r) => r.ok), results };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const arg = (f) => {
    const i = argv.indexOf(f);
    return i === -1 ? undefined : argv[i + 1];
  };
  const slotsPath = arg("--slots");
  const dir = arg("--dir");
  if (!slotsPath || !dir) {
    console.error("usage: slot-validate.mjs --slots <slots.json> --dir <asset-dir>");
    process.exit(1);
  }
  const { ok, results } = validateDir(loadSlots(slotsPath), dir);
  for (const r of results) {
    console.log(`${r.ok ? "[V]" : "[X]"} ${r.slot}`);
    for (const s of r.semantic) console.log(`      semantic: ${s}`);
    for (const p of r.packaging) console.log(`      packaging (informational): ${p}`);
  }
  process.exit(ok ? 0 : 1);
}
