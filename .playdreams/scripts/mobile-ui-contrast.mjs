// mobile-ui-contrast — WCAG contrast of TEXT OVER IMAGES, measured on the real capture. The ui-spec
// check (mobile-ui-check `spec`) only sees a text colour over a SOLID style fill; text over a
// texture, gradient or scene was unmeasured. This reads the capture's element-rects sidecar
// (<name>.rects.json, lib/capture-rects.mjs) and, per visible text element, the pixels behind it.
//
// METHOD, per text rect (image px, clipped to the PNG):
//   1. glyph mask   pixels within TEXT_TOL (per channel, 0..255) of the dumped text colour, dilated
//                   by 1 px to drop the anti-aliased fringe. Fewer than MIN_GLYPH_PX such pixels:
//                   the colour on screen is not the dumped one (shader, gradient fill, texture
//                   text) -> unverifiable for that element, never guessed.
//   2. background   the rect minus the mask. When that leaves < MIN_BG_FRACTION of the rect (text
//                   colour ~ background, or a rect hugging its glyphs) a RING of ring = max(2,
//                   fontPx/4) px around the rect is sampled instead, unmasked.
//   3. ratio        WCAG contrast of the text colour (alpha-composited over each sample) vs every
//                   background sample; the verdict uses the 5th PERCENTILE (a low tail, so a busy
//                   image fails on its bright/dark patches instead of averaging them away). min and
//                   median are reported beside it.
//   4. threshold    4.5:1, or 3:1 for large text (>= 24 pt with the image mapped onto the
//                   worst-case phone, mobile-ui-metrics worstScale — the same rule as `spec`).
//   An element below threshold FAILS; if it carries an outline or shadow (whose edge is what
//   actually separates it from the image) it is a WARN that names that reliance instead.
//
// Verdict: no sidecar, an unreadable PNG/sidecar, a sidecar of a different picture or no visible
// text -> unverifiable. Any element fail -> fail. Any element unverifiable -> unverifiable. Else pass.
// Canvases on a web page (their text is not dumped) and a truncated dump count as unmeasured
// elements too. `unmeasured[]` names every one with its reason, whatever the verdict.
import { existsSync, readFileSync } from "node:fs";
import { rectsPathFor } from "./lib/capture-rects.mjs";
import {
  contrastRatio,
  LIMITS,
  luminance,
  over,
  parseHex,
  worstScale,
} from "./mobile-ui-metrics.mjs";
import { decodePng } from "./png-codec.mjs";

export const TEXT_TOL = 40;
export const MIN_GLYPH_PX = 4;
export const MIN_BG_FRACTION = 0.2;
export const PERCENTILE = 0.05;

const r2 = (n) => Math.round(n * 100) / 100;
const ratioOf = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function pixelAt(img, x, y) {
  const i = (y * img.width + x) * 4;
  const a = img.data[i + 3] / 255; // a transparent capture pixel is composited over black
  return {
    r: (img.data[i] / 255) * a,
    g: (img.data[i + 1] / 255) * a,
    b: (img.data[i + 2] / 255) * a,
  };
}

const near = (p, fg) =>
  Math.max(Math.abs(p.r - fg.r), Math.abs(p.g - fg.g), Math.abs(p.b - fg.b)) * 255 <= TEXT_TOL;

/** Integer pixel bounds of a rect clipped to the image, or null when nothing is on the image. */
function bounds(img, rect) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(img.width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(img.height, Math.ceil(rect.y + rect.h));
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

/** Background samples behind one text rect: `{ samples[], glyphPx, source }`. */
export function sampleBackground(img, rect, fg, fontPx = 0) {
  const b = bounds(img, rect);
  if (!b) return { samples: [], glyphPx: 0, source: "none" };
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const mask = new Uint8Array(w * h);
  let glyphPx = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (near(pixelAt(img, b.x0 + x, b.y0 + y), fg)) {
        mask[y * w + x] = 1;
        glyphPx++;
      }
  const masked = (x, y) => {
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) return true;
      }
    return false;
  };
  const inside = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (!masked(x, y)) inside.push(pixelAt(img, b.x0 + x, b.y0 + y));
  if (inside.length >= MIN_BG_FRACTION * w * h)
    return { samples: inside, glyphPx, source: "inside" };
  const k = Math.max(2, Math.round(fontPx / 4));
  const ring = [];
  for (let y = b.y0 - k; y < b.y1 + k; y++)
    for (let x = b.x0 - k; x < b.x1 + k; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) continue;
      ring.push(pixelAt(img, x, y));
    }
  return { samples: ring, glyphPx, source: "ring" };
}

/** One text node of a sidecar -> a finding `{ id, level, ... }` (level pass|warn|fail|unverifiable). */
export function measureNode(img, node, ptPerPx) {
  const id = node.path ?? node.name;
  const out = (level, extra) => ({ id, text: node.text, level, ...extra });
  const fg = parseHex(node.textColor);
  if (!fg) return out("unverifiable", { why: "the dump records no text colour" });
  const fontPt = node.fontPx > 0 ? node.fontPx * ptPerPx : null;
  const need =
    fontPt !== null && fontPt >= LIMITS.largeTextPt ? LIMITS.contrastLarge : LIMITS.contrastText;
  const { samples, glyphPx, source } = sampleBackground(img, node.rect, fg, node.fontPx);
  if (source === "none") return out("unverifiable", { why: "the rect lies outside the capture" });
  if (glyphPx < MIN_GLYPH_PX)
    return out("unverifiable", {
      why: `no pixel in the rect is the dumped text colour ${node.textColor} — drawn by a shader, gradient or texture, or the dump is of another frame`,
    });
  if (!samples.length) return out("unverifiable", { why: "no background pixels to sample" });
  const ratios = samples
    .map((p) => {
      const t = luminance(over(fg, p));
      return ratioOf(t, luminance(p));
    })
    .sort((a, b) => a - b);
  const pick = (q) => ratios[Math.floor(q * (ratios.length - 1))];
  const m = {
    ratio: r2(pick(PERCENTILE)),
    min: r2(ratios[0]),
    median: r2(pick(0.5)),
    need,
    fontPt: fontPt === null ? null : r2(fontPt),
    samples: ratios.length,
    sample: source,
  };
  if (m.ratio >= need) return out("pass", m);
  const aid = node.outlinePx >= 1 ? "outline" : node.shadowColor ? "shadow" : null;
  if (aid) {
    const edge = aid === "outline" ? node.outlineColor : node.shadowColor;
    const sep = edge ? contrastRatio(node.textColor, edge) : null;
    return out("warn", { ...m, reliesOn: aid, textVsEdge: sep === null ? null : r2(sep) });
  }
  return out("fail", m);
}

/** A capture PNG (+ its sidecar) -> `{ status, findings[], measured, why? }`. Never throws. */
export function checkCapture(pngPath, { rectsPath = rectsPathFor(pngPath) } = {}) {
  const unv = (why) => ({ status: "unverifiable", findings: [], measured: 0, why });
  if (!existsSync(rectsPath))
    return unv(
      `no element-rects sidecar at ${rectsPath} — re-capture with a runner that writes one`,
    );
  let doc;
  let img;
  try {
    doc = JSON.parse(readFileSync(rectsPath, "utf8"));
  } catch (e) {
    return unv(`unreadable sidecar ${rectsPath} (${e.message})`);
  }
  if (doc?.space !== "image" || !Array.isArray(doc?.nodes))
    return unv(`${rectsPath} does not state image-pixel rects (space "image", nodes[])`);
  try {
    img = decodePng(readFileSync(pngPath));
  } catch (e) {
    return unv(`unreadable PNG ${pngPath} (${e.message})`);
  }
  if (doc.image?.w !== img.width || doc.image?.h !== img.height)
    return unv(
      `sidecar is of a ${doc.image?.w}x${doc.image?.h} image, the PNG is ${img.width}x${img.height} — two different pictures`,
    );
  const texts = doc.nodes.filter(
    (n) => n.visible !== false && typeof n.text === "string" && n.text.trim(),
  );
  if (!texts.length)
    return unv(
      `the sidecar has no visible text element${doc.canvasText === "not-dumped" ? " (canvas-drawn text is not dumped)" : ""}`,
    );
  const { scale } = worstScale({ width: img.width, height: img.height });
  const findings = texts.map((n) => measureNode(img, n, scale));
  // Text the dump cannot list one by one is still unmeasured text — named here, never ignored.
  if (doc.canvasText === "not-dumped" && doc.canvases > 0)
    findings.push({
      id: `canvas x${doc.canvases}`,
      level: "unverifiable",
      why: `${doc.canvases} canvas(es) on screen: text drawn into a canvas (Phaser/three.js) is not in the DOM dump`,
    });
  if (doc.truncated)
    findings.push({
      id: "dump-truncated",
      level: "unverifiable",
      why: `the dump stopped at ${doc.nodes.length} nodes — text past the cap was not dumped`,
    });
  const has = (l) => findings.some((f) => f.level === l);
  const measured = findings.filter((f) => f.level !== "unverifiable").length;
  const unmeasured = findings
    .filter((f) => f.level === "unverifiable")
    .map(({ id, text, why }) => ({ id, text, why }));
  const status = has("fail") ? "fail" : has("unverifiable") ? "unverifiable" : "pass";
  return {
    status,
    findings,
    measured,
    unmeasured,
    ...(status === "unverifiable"
      ? { why: `${unmeasured.length} unmeasured: ${unmeasured.map((u) => u.id).join(", ")}` }
      : {}),
  };
}

const MARKS = { pass: "[V]", warn: "[!]", fail: "[X]", unverifiable: "[?]" };

/** Text rendering for the `capture` mode of mobile-ui-check. */
export function renderCapture(path, r) {
  const head = `${MARKS[r.status]} ${path}: contrast over the capture, ${r.measured} text element(s) measured${r.why ? ` — ${r.why}` : ""}`;
  const lines = r.findings
    .filter((f) => f.level !== "pass")
    .map((f) =>
      f.level === "unverifiable"
        ? `  ${MARKS.unverifiable} contrast ${f.id}: ${f.why}`
        : `  ${MARKS[f.level]} contrast ${f.id} "${String(f.text).slice(0, 30)}": p5 ${f.ratio}:1 (min ${f.min}, median ${f.median}) < ${f.need}:1 [${f.sample}]${f.reliesOn ? ` — relies on its ${f.reliesOn}` : ""}`,
    );
  return [head, ...lines].join("\n");
}
