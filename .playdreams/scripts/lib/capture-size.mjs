// capture-size — the size side of the run-capture contract (B09), split out of run-capture.mjs for
// its line budget.
//   projectViewportSize: with no size requested, the capture window is the PROJECT's own viewport,
//     turned to its handheld orientation (I052) — never a hardcoded default, and never the desktop
//     window override a project keeps for previewing.
//   pinnedCanvas / sizeNote: a scene that pins its own canvas (content_scale_size, a fixed SubViewport
//     root) renders a canvas whose size differs from the window. The autoload's [SCREENSHOT-SIZE]
//     line is the only evidence of that; without it a pin is never assumed.
//   checkCaptureDims: the PNG's own IHDR against the requested W x H (re-exported by run-capture.mjs).
import { readFileSync } from "node:fs";
import path from "node:path";
import { pngInfo } from "../store-spec.mjs";

// Godot 4 DisplayServer.ScreenOrientation values.
const LANDSCAPE = new Set([0, 2, 4]); // landscape, reverse landscape, sensor landscape
const PORTRAIT = new Set([1, 3, 5]); // portrait, reverse portrait, sensor portrait

/** `[display]` key -> raw value from project.godot, or {} when the file is unreadable. */
function displaySettings(projectDir) {
  let text;
  try {
    text = readFileSync(path.join(projectDir, "project.godot"), "utf8");
  } catch {
    return {};
  }
  const out = {};
  let inDisplay = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inDisplay = line === "[display]";
      continue;
    }
    const eq = line.indexOf("=");
    if (inDisplay && eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

/** The project's viewport size, oriented. `{width, height}` or null when it declares none. */
export function projectViewportSize(projectDir) {
  const d = displaySettings(projectDir);
  const width = Number(d["window/size/viewport_width"]);
  const height = Number(d["window/size/viewport_height"]);
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0))
    return null;
  const orientation = Number(d["window/handheld/orientation"]);
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (PORTRAIT.has(orientation)) return { width: short, height: long };
  // An absent key reads NaN and keeps the declared shape (Godot's own default is landscape, but a
  // project that never set it is not asking to be turned).
  if (LANDSCAPE.has(orientation)) return { width: long, height: short };
  return { width, height };
}

const dims = (s) => `${s.width}x${s.height}`;

/** True when the autoload reported a canvas whose size differs from its window. */
export function pinnedCanvas(size) {
  return (
    !!size && (size.canvas.width !== size.window.width || size.canvas.height !== size.window.height)
  );
}

/** The explanation a pinned-canvas result carries. */
export function sizeNote(size) {
  return (
    `the scene pins its own canvas: it rendered ${dims(size.canvas)} inside a ` +
    `${dims(size.window)} window (screen scale ${size.scale}), so the PNG is the canvas size, ` +
    "not the requested window size."
  );
}

// Verify a produced capture's ACTUAL PNG dimensions match the requested store dims.
// The OS window-manager can clamp a large portrait window (e.g. a 1290x2796 phone
// slot) to the desktop size, so a "saved" frame may silently be the wrong size —
// which store validation would reject downstream. Fail LOUDLY here instead. Reads the
// file and its IHDR (pngInfo — the exact header predicate store-spec applies). No dims
// requested -> {ok:true} (the dev-QA path is unaffected). Pure but for the file read.
export function checkCaptureDims(pngPath, width, height) {
  if (width == null || height == null) return { ok: true };
  let info;
  try {
    info = pngInfo(readFileSync(pngPath));
  } catch (e) {
    return { ok: false, reason: `dim-check could not read ${pngPath}: ${e}` };
  }
  if (!info) return { ok: false, reason: `dim-check: not a PNG: ${pngPath}` };
  if (info.width !== width || info.height !== height) {
    return {
      ok: false,
      width: info.width,
      height: info.height,
      reason: `capture is ${info.width}x${info.height}, requested ${width}x${height} (window-manager clamp?)`,
    };
  }
  return { ok: true, width: info.width, height: info.height };
}
