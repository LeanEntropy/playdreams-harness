#!/usr/bin/env node
// jen-cta-contrast — does each screen's CTA still read as THE action after a palette change? (A32: a
// game-wide button recolour judged out of screen context sank one screen's CTA into its backdrop.)
// Measured on the capture, per screen, two numbers:
//   ctaVsBackdrop   WCAG contrast of the CTA vs the backdrop around it — fail below 3:1 (WCAG 2.x
//                   SC 1.4.11, non-text contrast of a UI component against adjacent colour)
//   hierarchy       with a secondary action: the CTA must stand out from ITS backdrop more than the
//                   secondary does from its own — else the secondary out-shouts the CTA (fail)
// Each region's luminance is the MEDIAN relative luminance of its pixels (robust to a label or an
// icon on the button). The backdrop is a ring around the region (max(4 px, 1/4 of its short side))
// unless an explicit backdrop rect is given.
//
// WHERE THE RECTS COME FROM. `x,y,w,h` in image pixels, or a node name/path resolved through the
// capture's `<name>.rects.json` sidecar (ui-node-rects.mjs, fail-closed). WHICH node is the CTA is
// declared by Jen per screen in `.playdreams/var/jen/cta-map.json` — `{ "<capture label>": { "cta":
// "<node|rect>", "secondary"?: …, "backdrop"?: … } }` — because the ui-spec carries no CTA role.
// jen-verdict.mjs runs ctaMapCheck before it records an `accepted` verdict on a declared screen.
// PNG or JPEG input (jen-value-map's decoder).
//
// usage: node jen-cta-contrast.mjs --png <capture> --cta <node|x,y,w,h> [--secondary <node|x,y,w,h>]
//          [--backdrop <x,y,w,h>]
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { decodeImage } from "./jen-value-map.mjs";
import { rectsPathFor } from "./lib/capture-rects.mjs";
import { luminance } from "./mobile-ui-metrics.mjs";
import { JEN_DIR } from "./paths.mjs";
import { loadRects, nodeRect } from "./ui-node-rects.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export const MIN_UI_CONTRAST = 3;
export const CTA_MAP = `${JEN_DIR}/cta-map.json`;

/** "x,y,w,h" -> rect (positive w/h), else null. */
export function parseRect(s) {
  const p = String(s ?? "")
    .split(",")
    .map((v) => Number(v.trim()));
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n)) || p[2] <= 0 || p[3] <= 0) return null;
  return { x: p[0], y: p[1], w: p[2], h: p[3] };
}

/** A rect string, or a node resolved through a loaded rects sidecar doc. `{ ok, rect }`/`{ ok, why }`. */
export function resolveRegion(spec, doc) {
  const r = parseRect(spec);
  if (r) return { ok: true, rect: r };
  if (!doc)
    return { ok: false, why: `"${spec}" is a node name and the capture has no rects sidecar` };
  const n = nodeRect(doc, spec);
  return n.ok ? { ok: true, rect: n.rect } : { ok: false, why: n.why };
}

const lumAt = (img, x, y) => {
  const i = (y * img.width + x) * 4;
  return luminance({ r: img.data[i] / 255, g: img.data[i + 1] / 255, b: img.data[i + 2] / 255 });
};

// Median luminance of the pixels in `outer` (clipped) that are NOT inside `hole`.
function medianLum(img, outer, hole = null) {
  const vals = [];
  const x0 = Math.max(0, Math.floor(outer.x));
  const y0 = Math.max(0, Math.floor(outer.y));
  const x1 = Math.min(img.width, Math.ceil(outer.x + outer.w));
  const y1 = Math.min(img.height, Math.ceil(outer.y + outer.h));
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      if (hole && x >= hole.x && x < hole.x + hole.w && y >= hole.y && y < hole.y + hole.h)
        continue;
      vals.push(lumAt(img, x, y));
    }
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const r2 = (v) => Math.round(v * 100) / 100;

function vsBackdrop(img, rect, backdrop) {
  const fg = medianLum(img, rect);
  const ring = Math.max(4, Math.round(Math.min(rect.w, rect.h) / 4));
  const around = { x: rect.x - ring, y: rect.y - ring, w: rect.w + 2 * ring, h: rect.h + 2 * ring };
  const bg = backdrop ? medianLum(img, backdrop) : medianLum(img, around, rect);
  return fg === null || bg === null ? null : { fg, ratio: ratio(fg, bg) };
}

/** Measure one screen. Rects are image px. `{ status, ctaVsBackdrop, …, findings[] }`. */
export function ctaContrast(img, { cta, secondary = null, backdrop = null }) {
  const c = vsBackdrop(img, cta, backdrop);
  if (!c) return { status: "unverifiable", findings: ["the CTA rect lies outside the capture"] };
  const out = { status: "pass", ctaVsBackdrop: r2(c.ratio), findings: [] };
  if (c.ratio < MIN_UI_CONTRAST)
    out.findings.push(
      `CTA vs backdrop ${r2(c.ratio)}:1 < ${MIN_UI_CONTRAST}:1 — the CTA blends into this screen's backdrop`,
    );
  if (secondary) {
    const s = vsBackdrop(img, secondary, backdrop);
    if (!s)
      return {
        ...out,
        status: "unverifiable",
        findings: ["the secondary rect lies outside the capture"],
      };
    out.secondaryVsBackdrop = r2(s.ratio);
    out.ctaVsSecondary = r2(ratio(c.fg, s.fg));
    if (s.ratio >= c.ratio)
      out.findings.push(
        `secondary ${r2(s.ratio)}:1 vs its backdrop stands out at least as much as the CTA (${r2(c.ratio)}:1) — the hierarchy is lost`,
      );
  }
  if (out.findings.length) out.status = "fail";
  return out;
}

/** Measure a capture for explicit specs: resolves node names via its rects sidecar. */
export function checkCapture(pngPath, { cta, secondary, backdrop }) {
  let img;
  try {
    img = decodeImage(readFileSync(pngPath), pngPath);
  } catch (e) {
    return { status: "unverifiable", findings: [`cannot decode ${pngPath}: ${e.message}`] };
  }
  const side = loadRects(rectsPathFor(pngPath));
  const doc = side.ok ? side.doc : null;
  const want = { cta, secondary, backdrop };
  const rects = {};
  for (const [k, spec] of Object.entries(want)) {
    if (spec === undefined || spec === null) continue;
    const r = resolveRegion(spec, doc);
    if (!r.ok) return { status: "unverifiable", findings: [`${k}: ${r.why}`] };
    rects[k] = r.rect;
  }
  return ctaContrast(img, rects);
}

/** The declared screen's check for a capture (label = file name without extension), or null. */
export function ctaMapCheck(root, pngPath) {
  const p = path.join(root, CTA_MAP);
  if (!existsSync(p)) return null;
  let map;
  try {
    map = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    return { status: "unverifiable", findings: [`${CTA_MAP} is not valid JSON: ${e.message}`] };
  }
  const entry = map?.[path.basename(pngPath).replace(/\.[^.]+$/, "")];
  if (!entry?.cta) return null;
  return checkCapture(pngPath, entry);
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const get = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const png = get("png");
  if (!png || !get("cta")) {
    console.error(
      "usage: jen-cta-contrast.mjs --png <capture> --cta <node|x,y,w,h> [--secondary <node|x,y,w,h>] [--backdrop <x,y,w,h>]",
    );
    process.exit(report("jen-cta-contrast", unverifiable("no --png or --cta given")));
  }
  const r = checkCapture(png, {
    cta: get("cta"),
    secondary: get("secondary"),
    backdrop: get("backdrop"),
  });
  console.log(JSON.stringify(r, null, 2));
  const v =
    r.status === "unverifiable"
      ? unverifiable(r.findings.join("; "))
      : verdict({
          status: r.status,
          checked: 1,
          of: 1,
          unit: "screen(s)",
          reason: r.findings.join("; "),
        });
  process.exit(report("jen-cta-contrast", v));
}
