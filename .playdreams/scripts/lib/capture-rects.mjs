// capture-rects — the element-positions sidecar every capture runner writes beside its PNG:
// `<name>.rects.json` (screenshots/home.png -> screenshots/home.rects.json). ONE format for every
// engine — schema 1, `space: "image"` — the one ui-node-rects.mjs already reads for ui-fidelity.
// Text nodes add `text`, `fontPx` (image px), `textColor` (#RRGGBBAA as drawn) and optionally
// `outlinePx`/`outlineColor`/`shadowColor`; mobile-ui-contrast.mjs measures them on the PNG.
//
// Producers: Godot autoloads/capture_rects.gd (via the Screenshot autoload), web
// run-web-capture.mjs (DOM text, lib/web-text-probe.mjs). Unity: none yet (_mobile-ui.md).
// The sidecar is DIAGNOSTIC: writing it never fails a capture, and its absence is reported as
// absent — a consumer reads that as unverifiable, never as a pass.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pngSize } from "../mobile-ui-metrics.mjs";

export const RECTS_SCHEMA_VERSION = 1;
const MAX_TEXT = 200;

/** The sidecar path for a PNG: <dir>/<name>.rects.json. */
export const rectsPathFor = (pngPath) => `${String(pngPath).replace(/\.png$/i, "")}.rects.json`;

/** Write a sidecar; never throws. `{ ok, path }` or `{ ok:false, why }`. */
export function writeRectsSidecar(pngPath, doc) {
  const p = rectsPathFor(pngPath);
  try {
    writeFileSync(p, `${JSON.stringify(doc)}\n`);
    return { ok: true, path: p };
  } catch (e) {
    return { ok: false, why: `could not write ${p}: ${e.message}` };
  }
}

/**
 * The Godot runner's view of the dump, from the parsed `[SCREENSHOT-RECTS]` marker fields on the
 * capture result: `{ status: "present", path, nodes }` or `{ status: "absent", why }`.
 */
export function godotRectsStatus(result, projectDir) {
  if (result?.rectsPath) {
    const abs = path.resolve(projectDir, result.rectsPath);
    if (existsSync(abs)) return { status: "present", path: abs, nodes: result.nodes };
    return { status: "absent", why: `the autoload announced ${abs} but it is not on disk` };
  }
  if (result?.rectsError)
    return { status: "absent", why: `the autoload's dump failed (${result.rectsError})` };
  return {
    status: "absent",
    why: "no [SCREENSHOT-RECTS] line — the project's screenshot.gd predates the dump or is customised",
  };
}

const hex2 = (n) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

/** A computed CSS colour ("rgb(1, 2, 3)", "rgba(1,2,3,0.5)", "rgb(1 2 3 / 50%)") -> "#rrggbbaa" | null. */
export function cssColorToHex(css, opacity = 1) {
  const m =
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(
      String(css ?? "").trim(),
    );
  if (!m) return null;
  let a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  a = Math.max(0, Math.min(1, a * opacity));
  return `#${hex2(+m[1])}${hex2(+m[2])}${hex2(+m[3])}${hex2(a * 255)}`;
}

/**
 * Build the sidecar from a DOM probe (lib/web-text-probe.mjs, CSS px) and the PNG's own size.
 * CSS px -> image px is per axis (image / innerSize), which is the device pixel ratio when the
 * screenshot is the viewport. Canvas-drawn text is not in the DOM: `canvases` says how many
 * canvases were present, and `canvasText: "not-dumped"` says plainly that their text is unseen.
 */
export function webRectsDoc({ probe, image, label }) {
  const sx = image.width / probe.innerWidth;
  const sy = image.height / probe.innerHeight;
  const r1 = (n) => Math.round(n * 10) / 10;
  const nodes = (probe.items ?? []).map((it) => {
    const n = {
      name: it.name,
      path: it.path,
      class: it.tag,
      visible: it.visible,
      rect: {
        x: r1(it.rect.x * sx),
        y: r1(it.rect.y * sy),
        w: r1(it.rect.w * sx),
        h: r1(it.rect.h * sy),
      },
      text: String(it.text).slice(0, MAX_TEXT),
      fontPx: r1(it.fontPx * sy),
    };
    const color = cssColorToHex(it.color, it.opacity ?? 1);
    if (color) n.textColor = color;
    if (it.strokePx > 0) {
      n.outlinePx = r1(it.strokePx * sy);
      const oc = cssColorToHex(it.strokeColor, it.opacity ?? 1);
      if (oc) n.outlineColor = oc;
    }
    if (it.shadow) n.shadowColor = cssColorToHex(it.shadow, it.opacity ?? 1) ?? "#000000ff";
    return n;
  });
  return {
    schemaVersion: RECTS_SCHEMA_VERSION,
    label,
    space: "image",
    image: { w: image.width, h: image.height },
    viewport: { w: probe.innerWidth, h: probe.innerHeight },
    canvasScale: { x: sx, y: sy },
    deviceScale: probe.dpr,
    producer: "web-dom",
    canvases: probe.canvases ?? 0,
    canvasText: "not-dumped",
    truncated: Boolean(probe.truncated),
    nodes,
  };
}

/**
 * Run the DOM probe on the page the screenshot was just taken of and write the sidecar.
 * Never throws: `{ status: "present", path, nodes, texts, canvases }` or `{ status: "absent", why }`.
 */
export async function dumpWebRects(page, pngPath, label, probeFn) {
  try {
    const probe = await page.evaluate(probeFn);
    const doc = webRectsDoc({ probe, image: pngSize(pngPath), label });
    const w = writeRectsSidecar(pngPath, doc);
    if (!w.ok) return { status: "absent", why: w.why };
    const texts = doc.nodes.filter((n) => n.visible).length;
    return {
      status: "present",
      path: w.path,
      nodes: doc.nodes.length,
      texts,
      canvases: doc.canvases,
    };
  } catch (e) {
    return { status: "absent", why: `DOM text probe failed: ${e.message}` };
  }
}
