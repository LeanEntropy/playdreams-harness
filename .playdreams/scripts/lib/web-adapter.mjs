// Which GPU adapter a web-runner page actually rendered with, and the bounded-output rule for
// the web screenshot folder (proposal E2).
//
// Routine smoke and capture stay headless and light: they only NAME the adapter and refuse to
// present a software-rendered fps as a performance number. Choosing a GPU, locking it and judging
// perf budgets is a separate, opt-in diagnostic, not this module's job.
//
//   classifyAdapter({ vendor, renderer }) -> { vendor, renderer, software, label }   (pure)
//   readAdapter(page) -> classified adapter | { unknown: true, label, reason }        (in-page)
//   capturesToPrune(files, { keep, protect }) -> names to delete                      (pure)
//   pruneCaptures(dir, { keep, protect, fs }) -> { removed: n, kept: n }
// `keep` comes from the one screenshot-retention setting (lib/screenshot-retention.mjs).

import * as nodeFs from "node:fs";
import path from "node:path";

// Software rasterisers and the generic Windows fallback driver: their fps measures the CPU.
export const SOFTWARE_RENDERER_RE =
  /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render driver|microsoft basic/i;

export function classifyAdapter(info) {
  const vendor = String(info?.vendor ?? "").trim();
  const renderer = String(info?.renderer ?? "").trim();
  if (!renderer && !vendor)
    return { unknown: true, software: null, label: "unknown (no WebGL context)", vendor, renderer };
  const software = SOFTWARE_RENDERER_RE.test(`${vendor} ${renderer}`);
  return {
    vendor,
    renderer,
    software,
    label: `${renderer || vendor}${software ? " [SOFTWARE]" : ""}`,
  };
}

// Reads the adapter of the GAME's own canvas when it holds a WebGL context (getContext with the
// same type returns the existing context, so this has no side effect). Falls back to a throwaway
// canvas, which reports the same browser-wide adapter, and says which one it used.
export async function readAdapter(page) {
  try {
    const raw = await page.evaluate(() => {
      const read = (gl) => {
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        return {
          vendor: String(gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR) ?? ""),
          renderer: String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ""),
        };
      };
      for (const c of document.querySelectorAll("canvas")) {
        for (const type of ["webgl2", "webgl"]) {
          let gl = null;
          try {
            gl = c.getContext(type);
          } catch {
            /* a canvas holding another context type */
          }
          if (gl) return { ...read(gl), source: "game-canvas" };
        }
      }
      const probe = document.createElement("canvas").getContext("webgl2");
      return probe ? { ...read(probe), source: "probe-canvas" } : { source: "none" };
    });
    return { ...classifyAdapter(raw), source: raw.source };
  } catch (e) {
    return {
      unknown: true,
      software: null,
      label: "unknown (read failed)",
      reason: String(e?.message || e),
    };
  }
}

// The runner's own output name: <kebab-label>-<ISO timestamp with - for : and .>.png
const CAPTURE_NAME_RE = /^[a-z0-9][a-z0-9-]*-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.png$/;

/** Pure: PNG names past the newest `keep` (by the timestamp in the name), never `protect`. */
export function capturesToPrune(files, { keep = 200, protect = [] } = {}) {
  if (!Number.isFinite(keep) || keep <= 0) return [];
  const pngs = files.filter((f) => CAPTURE_NAME_RE.test(f));
  const stamp = (f) => f.slice(-28, -4); // the ISO slug
  pngs.sort((a, b) => (stamp(a) < stamp(b) ? 1 : stamp(a) > stamp(b) ? -1 : 0));
  const keepSet = new Set([...pngs.slice(0, keep), ...protect.map((p) => path.basename(p))]);
  return pngs.filter((f) => !keepSet.has(f));
}

/** Deletes old captures and their sidecars (.json, .rects.json) in the runner's own folder. */
export function pruneCaptures(dir, { keep = 200, protect = [], fs = nodeFs } = {}) {
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return { removed: 0, kept: 0 };
  }
  const doomed = capturesToPrune(files, { keep, protect });
  let removed = 0;
  for (const png of doomed) {
    const base = png.slice(0, -4);
    for (const f of [png, `${png}.json`, `${base}.rects.json`, `${png}.rects.json`]) {
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* best effort */
      }
    }
    removed++;
  }
  return { removed, kept: files.filter((f) => CAPTURE_NAME_RE.test(f)).length - removed };
}
