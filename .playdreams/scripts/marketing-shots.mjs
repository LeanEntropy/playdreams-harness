// Store-image production tool — Dani's Option-A image pipeline (plan → capture → derive → place →
// check). Deterministic, zero-dep: it FEEDS the store-deploy layer byte-for-byte (never modifies it),
// producing the exact fastlane tree gatherPresent reads. Mirrors store-deploy.mjs conventions: pure
// fns exported + colocated tests, JSON to stdout, graceful *_missing degradation (never a false
// success), entrypoint guard, --project defaulting to cwd.
//
//   node marketing-shots.mjs plan    --store play|apple [--tablets] [--project <dir>]
//   node marketing-shots.mjs capture --store play|apple [--shot <id>] [--tablets] [--project <dir>]   (Godot only, P1)
//   node marketing-shots.mjs derive  [--icon <src.png>] [--feature-graphic <src.png>] [--store play]
//   node marketing-shots.mjs bake    --store play|apple [--slot <k>] [--text "..."] [band opts]        (marketing band)
//   node marketing-shots.mjs bake    --sample --store play|apple [--text "..."] [band opts]            (option A/B)
//   node marketing-shots.mjs place   --store play|apple [--tablets] [--project <dir>]
//   node marketing-shots.mjs check   --store play|apple [--tablets] [--project <dir>]
//   node marketing-shots.mjs adaptive build --icon <approved-master.png> [--bg-color #hex] [--out <dir>] [--canvas 432]
//   node marketing-shots.mjs adaptive check --foreground <png> --background <png> [--monochrome <png>] [--icon <master.png>]
//
// Band opts (all optional, bold defaults; CONTRAST with the game, never palette-match): --band-color
// <#hex> --band-color2 <#hex> --text-color <#hex> --text-color2 <#hex> --position top|bottom --wave
// --font <path.ttf> --manifest <labels.json> --band-height <0.15|15%|300px> --stroke "<w>px <#hex>"
// and a multi-line --text ("LINE ONE\nLINE TWO"); a band over the spec's tagline cap warns. Bake the raw captures into a MARKETING tree — the raw
// staged frames are NEVER touched; `place` then prefers a baked frame over its raw source per slot.
//
// Exit: plan/derive/place = 0 (informational). capture/bake = 0 all frames produced / 1 any failed.
// check = 0 staged set store-valid / 1 any dim/aspect/count/alpha/rounded-icon problem.
//
// Dims resolve LIVE from store-spec.mjs (never hardcoded); Godot writes RGBA so `place` flattens
// every capture/graphic to no-alpha (colorType 2) except slots that explicitly allow alpha (the Play
// icon). Screenshots are NEVER rescaled (genuine-render doctrine); icon/feature-graphic ART is derived
// (box-downscale / cover-crop) from GenAI masters. Doctrine: _store-deployment.md; plan rev 3, D4.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { copySidecar } from "./capture-provenance.mjs";
import { readConfig } from "./game-dir.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import {
  bandCapFor,
  captionText,
  checkBandCap,
  parseBandHeight,
  parseStroke,
} from "./marketing-band.mjs";
import { DANI_DIR, SHOT_LIST } from "./paths.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import {
  bakeBandOnto,
  discoverBrowser,
  fontToDataUri,
  noBrowserHint,
  SAMPLE_PRESETS,
} from "./store-image-baker.mjs";
import { recordPlacements } from "./store-shot-provenance.mjs";
import { checkAsset, checkRecommendation, loadSpec, pngInfo, STORES } from "./store-spec.mjs";

const LOCALE = "en-US"; // en-US only in P1
const SHOTS_DIR = `${DANI_DIR}/shots`; // staged frames: <project>/.playdreams/var/dani/shots/<store>/<slot>/
// Baked marketing frames: <project>/.playdreams/var/dani/marketing/<store>/<slot>/ — band-composited
// copies of the raw captures. `place` prefers a baked frame over its raw source; raw is never touched.
const MARKETING_DIR = `${DANI_DIR}/marketing`;
// Play screenshots have no fixed size in the spec; this portrait default has aspect EXACTLY 2.0 — the
// spec ceiling (maxAspect 2.0). A naive 1080x2400 (2.22) would REJECT. Overridable per shot list.
export const DEFAULT_SCREENSHOT_DIMS = { width: 1080, height: 2160 };

// ---- pure arg parsing -------------------------------------------------------
export function parseArgs(argv, cwd = process.cwd()) {
  const a = {
    cmd: null,
    sub: null, // second positional — `adaptive build` / `adaptive check`
    project: cwd,
    store: null,
    shot: null,
    icon: null,
    featureGraphic: null,
    slot: null,
    tablets: false,
    sample: false,
    manifest: null,
    font: null,
    text: null,
    foreground: null,
    background: null,
    monochrome: null,
    bgColor: null,
    outDir: null,
    canvas: ADAPTIVE_CANVAS_PX,
    band: {}, // collected band-style overrides for `bake`
  };
  const bandFlag = {
    "--band-color": "color",
    "--band-color2": "color2",
    "--text-color": "textColor",
    "--text-color2": "textColor2",
    "--position": "position",
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--project") a.project = path.resolve(argv[++i]);
    else if (v === "--store") a.store = argv[++i];
    else if (v === "--shot") a.shot = argv[++i];
    else if (v === "--slot") a.slot = argv[++i];
    else if (v === "--icon") a.icon = argv[++i];
    else if (v === "--feature-graphic") a.featureGraphic = argv[++i];
    else if (v === "--manifest") a.manifest = argv[++i];
    else if (v === "--font") a.font = argv[++i];
    else if (v === "--text") a.text = captionText(argv[++i]);
    else if (v === "--band-height") Object.assign(a.band, parseBandHeight(argv[++i]));
    else if (v === "--stroke") Object.assign(a.band, parseStroke(argv[++i]));
    else if (v === "--foreground") a.foreground = argv[++i];
    else if (v === "--background") a.background = argv[++i];
    else if (v === "--monochrome") a.monochrome = argv[++i];
    else if (v === "--bg-color") a.bgColor = argv[++i];
    else if (v === "--out") a.outDir = argv[++i];
    else if (v === "--canvas") a.canvas = Number(argv[++i]);
    else if (v === "--tablets") a.tablets = true;
    else if (v === "--sample") a.sample = true;
    else if (v === "--wave") a.band.wave = true;
    else if (bandFlag[v]) a.band[bandFlag[v]] = argv[++i];
    else if (!v.startsWith("--") && !a.cmd) a.cmd = v;
    else if (!v.startsWith("--") && !a.sub) a.sub = v;
  }
  return a;
}

// ---- pure image ops (flat RGBA in, flat RGBA out; encode chooses the output colorType) ------------

// Composite a flat-RGBA image over an opaque background so every pixel is fully opaque (alpha 255).
// The result is still flat RGBA — encode it with colorType 2 for the no-alpha PNG Play requires. Godot
// writes RGBA even for a fully-opaque frame, so this is the honest path to a store-legal no-alpha image.
export function flattenToRgb(rgba, width, height, bg = [255, 255, 255]) {
  const n = width * height;
  if (rgba.length !== n * 4)
    throw new Error(`flattenToRgb: data ${rgba.length} != ${n * 4} (w*h*4)`);
  const out = Buffer.allocUnsafe(n * 4);
  const [br, bgc, bb] = bg;
  for (let i = 0; i < n; i++) {
    const s = i * 4;
    const alpha = rgba[s + 3] / 255;
    out[s] = Math.round(rgba[s] * alpha + br * (1 - alpha));
    out[s + 1] = Math.round(rgba[s + 1] * alpha + bgc * (1 - alpha));
    out[s + 2] = Math.round(rgba[s + 2] * alpha + bb * (1 - alpha));
    out[s + 3] = 255;
  }
  return out;
}

// Integer box-downscale by `factor` (e.g. a 1024 icon master to 512 is factor 2). Averages each
// factor×factor block; keeps alpha (the Play icon may carry it). Dims must divide evenly by `factor`.
export function boxDownscale(rgba, width, height, factor) {
  if (!Number.isInteger(factor) || factor < 1)
    throw new Error(`boxDownscale: factor must be a positive integer, got ${factor}`);
  if (width % factor !== 0 || height % factor !== 0)
    throw new Error(`boxDownscale: ${width}x${height} not divisible by ${factor}`);
  const ow = width / factor;
  const oh = height / factor;
  const area = factor * factor;
  const out = Buffer.allocUnsafe(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let al = 0;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const s = ((oy * factor + dy) * width + (ox * factor + dx)) * 4;
          r += rgba[s];
          g += rgba[s + 1];
          b += rgba[s + 2];
          al += rgba[s + 3];
        }
      }
      const d = (oy * ow + ox) * 4;
      out[d] = Math.round(r / area);
      out[d + 1] = Math.round(g / area);
      out[d + 2] = Math.round(b / area);
      out[d + 3] = Math.round(al / area);
    }
  }
  return { data: out, width: ow, height: oh };
}

// Scale-to-cover + center-crop to tw×th (e.g. a 1536×1024 feature-graphic master to 1024×500).
// Nearest-neighbour sampling — deterministic, dependency-free. Keeps the source channels (flatten after).
export function coverCrop(rgba, width, height, tw, th) {
  const scale = Math.max(tw / width, th / height);
  const offX = (width * scale - tw) / 2;
  const offY = (height * scale - th) / 2;
  const out = Buffer.allocUnsafe(tw * th * 4);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(width - 1, Math.floor((x + offX) / scale));
      const sy = Math.min(height - 1, Math.floor((y + offY) / scale));
      const s = (sy * width + sx) * 4;
      const d = (y * tw + x) * 4;
      out[d] = rgba[s];
      out[d + 1] = rgba[s + 1];
      out[d + 2] = rgba[s + 2];
      out[d + 3] = rgba[s + 3];
    }
  }
  return { data: out, width: tw, height: th };
}

// Sample the four corner pixels' alpha, a few percent inset from each corner (past any antialiased
// edge). A full-bleed square icon is opaque edge-to-edge, so every corner reads ~255; a circular
// "sticker" mask baked onto a square canvas leaves the corners transparent (alpha ~0). flat RGBA in.
export function iconCornerAlphas(rgba, width, height, inset) {
  const d = inset ?? Math.max(1, Math.round(Math.min(width, height) * 0.04));
  const at = (x, y) => rgba[(y * width + x) * 4 + 3];
  return [at(d, d), at(width - 1 - d, d), at(d, height - 1 - d), at(width - 1 - d, height - 1 - d)];
}

// A store icon must be FULL-BLEED (edge-to-edge art) — the store applies its own rounding, so a source
// that already carries a rounded/circular mask (transparent corners) double-rounds and looks wrong.
// Passing icons have opaque corners; a rounded mask fails with the minimum corner alpha it saw. RGB
// icons (no alpha channel) are opaque by construction and always pass.
export function assertFullBleedIcon(rgba, width, height, threshold = 200) {
  const corners = iconCornerAlphas(rgba, width, height);
  const minAlpha = Math.min(...corners);
  return { ok: minAlpha >= threshold, minAlpha, corners, threshold };
}

// ---- Android adaptive-icon geometry ------------------------------------------------------------
//
// Sources: developer.android.com "Create adaptive icons" ("Size all layers to 108x108 dp"; "The outer
// 18 dp on each of the four sides of the layers is reserved for masking and to create visual effects
// such as parallax or pulsing"; "the inner 66x66 dp of the icon appears within the masked viewport")
// and AdaptiveIconDrawable.getExtraInsetFraction() == 1/4 of the viewport per side (72 * 0.25 = 18).
//
// So THREE nested rectangles, and confusing them is the whole bug class:
//   108 dp  canvas   — what you author. 432 px in Godot's launcher_icons/adaptive_* slots (xxxhdpi, 4x).
//    72 dp  VIEWPORT — the only part ever composited. 66.67% linear / 44.4% of the canvas AREA.
//                      Everything outside it is discarded BEFORE any mask is applied.
//    66 dp  SAFE ZONE — the region that survives every OEM mask shape (circle, squircle, rounded
//                      square, teardrop). 61.1% linear. A circle mask inscribed in the viewport keeps
//                      pi/4 = 78.5% of the viewport, i.e. ~34.9% of the authored canvas.
//
// Consequence: a full-bleed design dropped into adaptive_foreground is cropped to its central 66.67%
// and scaled ~1.5x on device — which is why "the source PNG looks right" and "the packaged artifact
// verifies" can both be true while the launcher icon is destroyed. Verify by rendering the pipeline
// (composite -> crop to viewport -> mask), never by eyeballing the master.
export const ADAPTIVE_DP = { layer: 108, reserved: 18, viewport: 72, safeZone: 66 };
export const ADAPTIVE_CANVAS_PX = 432; // Godot's adaptive_{foreground,background,monochrome}_432x432

// Resolve the px geometry for a canvas. Multiples of 18 px keep every derived edge an integer (432 =
// xxxhdpi 4x, 324 = xxhdpi 3x, 216 = xhdpi 2x, 162 = hdpi 1.5x, 108 = mdpi 1x).
export function adaptiveGeometry(canvasPx = ADAPTIVE_CANVAS_PX) {
  if (!Number.isInteger(canvasPx) || canvasPx <= 0 || canvasPx % 18 !== 0)
    throw new Error(
      `adaptiveGeometry: canvas must be a positive multiple of 18 px (108 dp density buckets); got ${canvasPx}`,
    );
  const pxPerDp = canvasPx / ADAPTIVE_DP.layer;
  const viewportPx = Math.round(ADAPTIVE_DP.viewport * pxPerDp);
  const safeZonePx = Math.round(ADAPTIVE_DP.safeZone * pxPerDp);
  return {
    canvasPx,
    pxPerDp,
    viewportPx,
    safeZonePx,
    offsetPx: (canvasPx - viewportPx) / 2, // == reserved * pxPerDp
    viewportFraction: viewportPx / canvasPx,
    extraInsetFraction: 0.25,
  };
}

// Deterministic box-filter area resample to arbitrary dims (boxDownscale only handles integer
// factors, and real masters are 1024/1536, which do not divide 288). RGB is alpha-weighted so
// transparent padding never bleeds into the edge colour.
export function areaResample(rgba, width, height, tw, th) {
  if (!Number.isInteger(tw) || !Number.isInteger(th) || tw < 1 || th < 1)
    throw new Error(`areaResample: bad target ${tw}x${th}`);
  const out = Buffer.alloc(tw * th * 4);
  const rx = width / tw;
  const ry = height / th;
  for (let y = 0; y < th; y++) {
    const y0 = Math.floor(y * ry);
    const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((y + 1) * ry)));
    for (let x = 0; x < tw; x++) {
      const x0 = Math.floor(x * rx);
      const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((x + 1) * rx)));
      let r = 0;
      let g = 0;
      let b = 0;
      let aSum = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const s = (yy * width + xx) * 4;
          const al = rgba[s + 3];
          r += rgba[s] * al;
          g += rgba[s + 1] * al;
          b += rgba[s + 2] * al;
          aSum += al;
          n++;
        }
      }
      const d = (y * tw + x) * 4;
      if (aSum > 0) {
        out[d] = Math.round(r / aSum);
        out[d + 1] = Math.round(g / aSum);
        out[d + 2] = Math.round(b / aSum);
      }
      out[d + 3] = n ? Math.round(aSum / n) : 0;
    }
  }
  return { data: out, width: tw, height: th };
}

// Tight bounding box of pixels at or above `alphaMin`. `empty` when the image is fully transparent.
export function contentBounds(rgba, width, height, alphaMin = 8) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] < alphaMin) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { empty: true, x0: 0, y0: 0, x1: -1, y1: -1, width: 0, height: 0 };
  return { empty: false, x0, y0, x1, y1, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

// Distinct opaque RGB values, capped so a photographic layer does not build a huge set.
export function distinctOpaqueColors(rgba, width, height, cap = 64) {
  const seen = new Set();
  let minAlpha = 255;
  for (let i = 0; i < width * height; i++) {
    const s = i * 4;
    const a = rgba[s + 3];
    if (a < minAlpha) minAlpha = a;
    if (a < 8) continue;
    seen.add((rgba[s] << 16) | (rgba[s + 1] << 8) | rgba[s + 2]);
    if (seen.size > cap) break;
  }
  return { count: seen.size, capped: seen.size > cap, minAlpha, first: [...seen][0] ?? null };
}

// Modal colour of the artwork's bottom band ("the ground"), quantized to 8-level buckets then averaged
// inside the winning bucket. The adaptive BACKGROUND is one flat solid colour; bleeding the master's
// edge pixels outward reads as smearing on device, so this is how the fill colour is chosen.
export function sampleGroundColor(rgba, width, height, bandFraction = 0.12) {
  const y0 = Math.max(0, height - Math.max(1, Math.round(height * bandFraction)));
  const buckets = new Map();
  for (let y = y0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      if (rgba[s + 3] < 128) continue;
      const key = ((rgba[s] >> 5) << 10) | ((rgba[s + 1] >> 5) << 5) | (rgba[s + 2] >> 5);
      const b = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      b.n++;
      b.r += rgba[s];
      b.g += rgba[s + 1];
      b.b += rgba[s + 2];
      buckets.set(key, b);
    }
  }
  if (!buckets.size) return [255, 255, 255];
  let best = null;
  for (const b of buckets.values()) if (!best || b.n > best.n) best = b;
  return [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)];
}

// THE METHOD (I096): scale the approved master to EXACTLY FILL the 72 dp viewport and centre it on
// the 108 dp canvas, so the system's viewport crop returns the master unchanged. Do NOT inset it
// smaller (the art then floats on the background field) and do NOT full-bleed it (the crop eats a
// third of it). SCALE + PLACEMENT are also the only two operations an approved image permits.
export function composeAdaptiveForeground(rgba, width, height, canvasPx = ADAPTIVE_CANVAS_PX) {
  if (width !== height)
    throw new Error(`composeAdaptiveForeground: master must be square; got ${width}x${height}`);
  const geo = adaptiveGeometry(canvasPx);
  const fit = areaResample(rgba, width, height, geo.viewportPx, geo.viewportPx);
  const out = Buffer.alloc(canvasPx * canvasPx * 4); // transparent
  for (let y = 0; y < geo.viewportPx; y++) {
    const src = y * geo.viewportPx * 4;
    const dst = ((y + geo.offsetPx) * canvasPx + geo.offsetPx) * 4;
    fit.data.copy(out, dst, src, src + geo.viewportPx * 4);
  }
  return { data: out, width: canvasPx, height: canvasPx, geometry: geo, viewport: fit };
}

// The background layer: ONE flat solid opaque colour across the whole 108 dp canvas.
export function composeAdaptiveBackground(rgb, canvasPx = ADAPTIVE_CANVAS_PX) {
  adaptiveGeometry(canvasPx); // validate
  const out = Buffer.alloc(canvasPx * canvasPx * 4);
  for (let i = 0; i < canvasPx * canvasPx; i++) {
    const s = i * 4;
    out[s] = rgb[0];
    out[s + 1] = rgb[1];
    out[s + 2] = rgb[2];
    out[s + 3] = 255;
  }
  return { data: out, width: canvasPx, height: canvasPx };
}

// Fraction of the foreground's opaque pixels that fall OUTSIDE the 66 dp safe circle. Advisory: a
// square master always spills its corners, which is expected — a high number means key content
// (a wordmark, a brand band) is riding in territory some launcher masks will cut.
export function safeZoneOverflow(rgba, width, height, geo) {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const r2 = (geo.safeZonePx / 2) ** 2;
  let inside = 0;
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] < 8) continue;
      total++;
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) inside++;
    }
  }
  return { total, inside, outsideFraction: total ? 1 - inside / total : 0 };
}

// Render the REAL pipeline and audit it: composite is implicit (fg over bg), crop to the viewport,
// then mask. Every finding here is a defect the existing manifest gate and package audit cannot see,
// because the source PNGs are well-formed and correctly packaged in every one of these cases.
//   layers: { foreground, background, monochrome?, master? } each { data, width, height }
export function checkAdaptiveLayers(layers, { underfillRatio = 0.9 } = {}) {
  const findings = [];
  const fail = (code, detail) => findings.push({ code, severity: "fail", detail });
  const warn = (code, detail) => findings.push({ code, severity: "warn", detail });
  const { foreground: fg, background: bg, monochrome: mono, master } = layers;
  if (!fg || !bg) {
    fail("layer_missing", "both --foreground and --background are required");
    return { ok: false, findings, geometry: null };
  }
  if (fg.width !== fg.height || bg.width !== bg.height)
    fail(
      "canvas_not_square",
      `foreground ${fg.width}x${fg.height}, background ${bg.width}x${bg.height}`,
    );
  if (fg.width !== bg.width || fg.height !== bg.height)
    fail(
      "canvas_mismatch",
      `foreground ${fg.width}x${fg.height} != background ${bg.width}x${bg.height} — both layers are one 108 dp canvas`,
    );
  let geo = null;
  try {
    geo = adaptiveGeometry(fg.width);
  } catch (e) {
    fail("canvas_bad_size", e.message);
    return { ok: false, findings, geometry: null };
  }
  // The exact signature of the shipped bug: one image dropped into both slots.
  if (fg.data.equals(bg.data))
    fail(
      "layers_identical",
      "foreground and background are byte-identical — the full-bleed mistake: the artwork is being cropped to its central 66.67% and the background is not a flat fill",
    );
  const box = contentBounds(fg.data, fg.width, fg.height);
  if (box.empty) fail("foreground_empty", "foreground has no opaque pixels");
  else {
    const lo = geo.offsetPx;
    const hi = geo.offsetPx + geo.viewportPx - 1;
    if (box.x0 < lo || box.y0 < lo || box.x1 > hi || box.y1 > hi)
      fail(
        "foreground_exceeds_viewport",
        `content bbox [${box.x0},${box.y0}..${box.x1},${box.y1}] leaves the ${ADAPTIVE_DP.viewport} dp viewport [${lo}..${hi}] — everything outside is discarded before masking`,
      );
    else if (Math.max(box.width, box.height) < geo.viewportPx * underfillRatio)
      fail(
        "foreground_underfills_viewport",
        `content is ${box.width}x${box.height} of a ${geo.viewportPx} px viewport — scale the master to FILL the viewport; an inset floats the art on the background field`,
      );
    const spill = safeZoneOverflow(fg.data, fg.width, fg.height, geo);
    if (spill.outsideFraction > 0.25)
      warn(
        "safe_zone_spill",
        `${(spill.outsideFraction * 100).toFixed(1)}% of foreground pixels sit outside the ${ADAPTIVE_DP.safeZone} dp safe circle — check no key element (wordmark, brand band) rides there`,
      );
  }
  const bgColors = distinctOpaqueColors(bg.data, bg.width, bg.height);
  // Deliberately EXACT: the adaptive background layer must be fully opaque for the platform. Note
  // gpt-image-2 native-alpha output tops out at alpha 254, so a natively-generated image would fail
  // here by design - the icon/background asset types default to opaque precisely so it never is one.
  if (bgColors.minAlpha < 255)
    fail(
      "background_transparent",
      `background min alpha ${bgColors.minAlpha} — it must be fully opaque`,
    );
  if (bgColors.count > 1)
    fail(
      "background_not_flat",
      `background has ${bgColors.capped ? ">64" : bgColors.count} distinct colours — it must be ONE flat solid colour; bled edge pixels read as smearing on device`,
    );
  if (mono) {
    const m = distinctOpaqueColors(mono.data, mono.width, mono.height);
    if (m.count > 1)
      fail(
        "monochrome_not_single_colour",
        `monochrome layer has ${m.capped ? ">64" : m.count} distinct colours — by spec it is a flat single-colour silhouette the system tints; it cannot carry colour or a wordmark`,
      );
  }
  // I006 made structural: an approved master is frozen at PIXEL level. Scale and placement are the
  // only permitted operations, so the viewport region MUST be the master, resampled and nothing else.
  if (master) {
    if (master.width !== master.height)
      fail("master_not_square", `master ${master.width}x${master.height}`);
    else {
      const want = areaResample(
        master.data,
        master.width,
        master.height,
        geo.viewportPx,
        geo.viewportPx,
      );
      const got = Buffer.alloc(geo.viewportPx * geo.viewportPx * 4);
      for (let y = 0; y < geo.viewportPx; y++) {
        const src = ((y + geo.offsetPx) * fg.width + geo.offsetPx) * 4;
        fg.data.copy(got, y * geo.viewportPx * 4, src, src + geo.viewportPx * 4);
      }
      if (!got.equals(want.data))
        fail(
          "master_altered",
          "the foreground's viewport region is not the approved master scaled — approved art is frozen at pixel level; solve the platform constraint in the CONTAINER (canvas, layer split, flat background, placement) or ASK, never by editing the artwork",
        );
    }
  }
  return { ok: !findings.some((f) => f.severity === "fail"), findings, geometry: geo };
}

// ---- pure spec/plan logic ---------------------------------------------------

// A slot is a tablet screenshot slot when the spec marks it `tablet:true` (Play 7"/10", Apple iPad).
function isTabletSlot(a) {
  return a?.tablet === true;
}

// The primary phone screenshot slot: the required screenshots slot that is NOT a tablet. A portrait
// phone capture (no fixed tablet size on Play) qualifies for the tablet slots, so tablet slots reuse
// these genuine renders rather than re-rendering the same scene.
export function primaryScreenshotSlotKey(spec) {
  const a = (spec.assets ?? []).find(
    (x) => x.required && classifySlot(x) === "screenshots" && !isTabletSlot(x),
  );
  return a ? a.key : null;
}

// A tablet slot can reuse the phone captures only when it imposes no fixed size (Play tablets: minDim/
// maxDim only). A fixed-size tablet slot (Apple iPad, its own `sizes`) must be captured at its dims.
function tabletReuses(a) {
  return isTabletSlot(a) && !a.width && !(Array.isArray(a.sizes) && a.sizes.length);
}

function assetSpec(spec, slotKey) {
  const a = (spec.assets ?? []).find((x) => x.key === slotKey);
  if (!a) throw new Error(`unknown slot ${slotKey} for store ${spec.store}`);
  return a;
}

// A store slot is fed either by engine captures (a directory of shots) or by derived art (a single
// fixed-size file), or ships in the binary (Apple's marketing icon — never a placement target).
function classifySlot(a) {
  if (a.inBinary) return "in-binary";
  if (a.file) return "derived"; // single fixed-size image (icon, featureGraphic)
  if (a.dir) return "screenshots"; // directory of engine captures
  return "unknown";
}

// A spec `sizes` array carries every size the store ACCEPTS for that slot (Apple lists 2-3 per device
// class). It is a SET, not a ranked list — array order carries no meaning and must never be read as
// priority (it silently was, and Dani captured the 6.9" iPhone class at 1290x2796 instead of
// 1320x2868). The capture target is therefore explicit: the slot's declared `captureSize`, or — when a
// slot declares none — the LARGEST accepted size by pixel area, which is the newest flagship device's
// native resolution for that class. Capturing large means the store downscales for older devices in
// the class; capturing at a smaller accepted size hands the flagship an upscaled, soft screenshot.
// store-spec.test.mjs pins `captureSize === largest(sizes)` so the two can never silently disagree.
export function pickCaptureSize(assetSpec_) {
  if (Array.isArray(assetSpec_.captureSize)) return assetSpec_.captureSize;
  return assetSpec_.sizes.reduce((best, s) => (s[0] * s[1] > best[0] * best[1] ? s : best));
}

// Resolve a slot's exact pixel dims LIVE from the spec: an explicit shot-list override wins; then the
// slot's declared capture size (Apple device classes — see pickCaptureSize) / width×height (Play
// icon+graphic); else the portrait default (Play screenshots carry no fixed size in the spec).
// overrides = { <slotKey>: [w,h] | {width,height} }.
export function resolveSlotDims(spec, slotKey, overrides = {}) {
  const ov = overrides[slotKey];
  if (ov) {
    const [w, h] = Array.isArray(ov) ? ov : [ov.width, ov.height];
    return { width: w, height: h, source: "override" };
  }
  const a = assetSpec(spec, slotKey);
  if (Array.isArray(a.sizes) && a.sizes.length) {
    const [w, h] = pickCaptureSize(a);
    return { width: w, height: h, source: "spec-capture-size" };
  }
  if (a.width && a.height) return { width: a.width, height: a.height, source: "spec-wh" };
  return { ...DEFAULT_SCREENSHOT_DIMS, source: "default" };
}

// The repo-relative destination for a slot, derived from the spec so it matches gatherPresent BYTE FOR
// BYTE: Play → fastlane/metadata/android/<locale>/images/{icon.png,featureGraphic.png,phoneScreenshots/};
// Apple → fastlane/screenshots/<locale>/<deviceClass>/. Single-file slots return {file}, dirs {dir}.
export function placementPath(store, spec, slotKey, locale = LOCALE) {
  const a = assetSpec(spec, slotKey);
  if (a.inBinary) throw new Error(`slot ${slotKey} ships in the binary — not a placement target`);
  const root =
    store === "play" ? `${spec.metadataDir}/${locale}` : `${spec.screenshotsDir}/${locale}`;
  if (a.file) return { file: `${root}/${a.file}`, dir: null };
  if (a.dir) return { file: null, dir: `${root}/${a.dir}` };
  throw new Error(`slot ${slotKey} has neither file nor dir in the spec`);
}

// Validate the Dani-authored shot list — an internal working artifact, no JSON-schema file, so the tool
// itself is the constraint authority for the fields it consumes. Fails loudly on anything missing.
export function validateShotList(shotList) {
  if (!shotList || typeof shotList !== "object") throw new Error("shot-list.json: not an object");
  if (!Array.isArray(shotList.shots) || shotList.shots.length === 0)
    throw new Error("shot-list.json: `shots` must be a non-empty array");
  shotList.shots.forEach((s, i) => {
    for (const k of ["id", "scene", "label"]) {
      if (!s[k] || typeof s[k] !== "string")
        throw new Error(`shot-list.json: shots[${i}] missing required string field '${k}'`);
    }
    if (s.afterFrames != null && !Number.isInteger(s.afterFrames))
      throw new Error(`shot-list.json: shots[${i}].afterFrames must be an integer`);
  });
  return true;
}

// Resolve the shot list against a store spec: every REQUIRED slot with its exact dims and its source
// (engine capture per shot / derive / in-binary). Optional tablet screenshot slots (Play 7"/10") are
// included only when opted in (opts.tablets or shotList.tablets) — they reuse the phone captures when
// the store imposes no fixed tablet size, else they capture at their own dims.
export function planShots(shotList, spec, opts = {}) {
  validateShotList(shotList);
  const wantTablets = opts.tablets ?? shotList.tablets ?? false;
  const locale = shotList.locale ?? LOCALE;
  const overrides = shotList.dims?.[spec.store] ?? {};
  const shots = shotList.shots.map((s) => ({
    id: s.id,
    scene: s.scene,
    label: s.label,
    afterFrames: s.afterFrames ?? null,
  }));
  const phoneKey = primaryScreenshotSlotKey(spec);
  const slots = [];
  for (const a of spec.assets ?? []) {
    const kind = classifySlot(a);
    if (kind === "in-binary") {
      slots.push({
        key: a.key,
        kind,
        required: !!a.required,
        note: a.note ?? "ships in the app binary",
      });
      continue;
    }
    const optIn = wantTablets && isTabletSlot(a);
    if (!a.required && !optIn) continue; // required slots + (opted-in) tablet slots
    const dims = resolveSlotDims(spec, a.key, overrides);
    if (kind === "derived") {
      slots.push({ key: a.key, kind, required: true, dims, source: "derive" });
    } else {
      const [min, max] = a.count ?? [1, Number.POSITIVE_INFINITY];
      const reuseFrom = tabletReuses(a) ? phoneKey : null;
      slots.push({
        key: a.key,
        kind,
        required: !!a.required,
        tablet: isTabletSlot(a),
        reuseFrom,
        dims,
        count: [min, max],
        // A reuse tablet slot is filled from the phone frames at place time, so it needs no shots of
        // its own; a capture tablet slot (fixed size) and the phone slot carry the shot list.
        shots: reuseFrom ? [] : shots,
        shortfall:
          !reuseFrom && shots.length < min ? `only ${shots.length} shots, need ${min}` : null,
      });
    }
  }
  return { store: spec.store, locale, tablets: wantTablets, slots };
}

// ---- impure helpers ---------------------------------------------------------
function out(obj, code) {
  console.log(JSON.stringify(obj, null, 2));
  process.exit(code);
}

function rel(project, abs) {
  return path.relative(project, abs).split(path.sep).join("/");
}

function stagePath(project, store, slot, file) {
  return path.join(project, SHOTS_DIR, store, slot, file);
}

function requireStore(cmd, store) {
  if (!STORES.includes(store))
    out({ cmd, status: "store_required", detail: "--store play|apple is required" }, 1);
}

function loadShotList(project) {
  const p = path.join(project, SHOT_LIST);
  if (!existsSync(p))
    return {
      ok: false,
      status: "shot_list_missing",
      detail: `${SHOT_LIST} not found — author it first`,
    };
  let shotList;
  try {
    shotList = JSON.parse(readFileSync(p, "utf8"));
    validateShotList(shotList);
  } catch (e) {
    return { ok: false, status: "shot_list_invalid", detail: String((e && e.message) || e) };
  }
  return { ok: true, shotList };
}

function resolveMaster(project, p) {
  return path.isAbsolute(p) ? p : path.join(project, p);
}

// Ensure art/marketing/ exists with a .gdignore so a gameDir:"." project's engine never imports the
// GenAI masters that live there (they are Dani's source, not game assets).
function ensureMarketingDir(project) {
  const dir = path.join(project, "art", "marketing");
  mkdirSync(dir, { recursive: true });
  const gd = path.join(dir, ".gdignore");
  if (!existsSync(gd)) writeFileSync(gd, "");
}

// Copy a staged frame into its store destination, flattening to no-alpha (colorType 2) unless the slot
// explicitly allows alpha. This is the SINGLE place the no-alpha guarantee is enforced for captures.
function normalizeInto(srcPath, destPath, flatten) {
  mkdirSync(path.dirname(destPath), { recursive: true });
  if (!flatten) {
    copyFileSync(srcPath, destPath);
    return { flattened: false };
  }
  const { width, height, data } = decodePng(readFileSync(srcPath));
  writeFileSync(
    destPath,
    encodePng({ width, height, data: flattenToRgb(data, width, height), colorType: 2 }),
  );
  return { flattened: true };
}

function pngsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort();
}

function stagedFiles(project, store, slotKey) {
  return pngsIn(path.join(project, SHOTS_DIR, store, slotKey));
}

function markedFiles(project, store, slotKey) {
  return pngsIn(path.join(project, MARKETING_DIR, store, slotKey));
}

// The frames `place`/`check` should treat as the slot's source: a baked marketing set wins over the
// raw captures (the band-composited copies are what ship); otherwise the raw staged captures. Returns
// { dir, files, baked }. Raw captures are never mutated — baking writes a parallel MARKETING_DIR tree.
function sourceFramesFor(project, store, slotKey) {
  const baked = markedFiles(project, store, slotKey);
  if (baked.length)
    return { dir: path.join(project, MARKETING_DIR, store, slotKey), files: baked, baked: true };
  return {
    dir: path.join(project, SHOTS_DIR, store, slotKey),
    files: stagedFiles(project, store, slotKey),
    baked: false,
  };
}

// ---- subcommands ------------------------------------------------------------
function cmdPlan(args) {
  requireStore("plan", args.store);
  const spec = loadSpec(args.store);
  const sl = loadShotList(args.project);
  if (!sl.ok) out({ cmd: "plan", store: args.store, status: sl.status, detail: sl.detail }, 1);
  out({ cmd: "plan", ...planShots(sl.shotList, spec, { tablets: args.tablets }) }, 0);
}

function cmdCapture(args) {
  requireStore("capture", args.store);
  const engine = (readConfig(args.project) ?? {}).engine ?? "godot";
  if (engine !== "godot")
    out(
      {
        cmd: "capture",
        store: args.store,
        status: "engine_unsupported",
        engine,
        detail: "P1 store-image capture is Godot-only",
      },
      1,
    );
  const spec = loadSpec(args.store);
  const sl = loadShotList(args.project);
  if (!sl.ok) out({ cmd: "capture", store: args.store, status: sl.status, detail: sl.detail }, 1);
  const plan = planShots(sl.shotList, spec, { tablets: args.tablets });
  const runCaptureScript = path.join(args.project, ".playdreams", "scripts", "run-capture.mjs");
  const staged = [];
  let failed = 0;
  // Reuse tablet slots carry no shots (they inherit the phone frames at place time); capture only the
  // slots that actually render (the phone slot + any fixed-size capture tablet slot).
  for (const slot of plan.slots.filter((s) => s.kind === "screenshots" && !s.reuseFrom)) {
    mkdirSync(path.join(args.project, SHOTS_DIR, args.store, slot.key), { recursive: true });
    slot.shots.forEach((shot, idx) => {
      if (args.shot && shot.id !== args.shot) return;
      const capArgs = [runCaptureScript, shot.scene, `${args.store}-${slot.key}-${shot.id}`];
      if (shot.afterFrames != null) capArgs.push(String(shot.afterFrames));
      // --store-dims: a store slot must be EXACTLY these pixels, even for a scene that pins its canvas.
      capArgs.push("--width", String(slot.dims.width), "--height", String(slot.dims.height));
      capArgs.push("--store-dims");
      const r = spawnSync(process.execPath, capArgs, { cwd: args.project, encoding: "utf8" });
      let res;
      try {
        res = JSON.parse((r.stdout || "").trim().split(/\r?\n/).at(-1) || "{}");
      } catch {
        res = { status: "capture_failed", error: (r.stderr || "").trim() || `exit ${r.status}` };
      }
      if (res.status === "ok" && res.pngPath && existsSync(res.pngPath)) {
        const dst = stagePath(
          args.project,
          args.store,
          slot.key,
          `${String(idx + 1).padStart(2, "0")}-${shot.id}.png`,
        );
        copyFileSync(res.pngPath, dst);
        copySidecar(res.pngPath, dst); // the capture's provenance travels with the staged frame
        staged.push({
          slot: slot.key,
          shot: shot.id,
          dims: slot.dims,
          staged: rel(args.project, dst),
        });
      } else {
        failed++;
        staged.push({
          slot: slot.key,
          shot: shot.id,
          status: res.status ?? "error",
          error: res.error ?? null,
        });
      }
    });
  }
  out({ cmd: "capture", store: args.store, staged, failed }, failed ? 1 : 0);
}

function cmdDerive(args) {
  const store = STORES.includes(args.store) ? args.store : "play"; // derived slots are Play's
  const spec = loadSpec(store);
  ensureMarketingDir(args.project);
  const derived = [];
  if (args.icon) {
    const src = resolveMaster(args.project, args.icon);
    if (!existsSync(src)) out({ cmd: "derive", status: "icon_master_missing", detail: src }, 1);
    const { width, height, data } = decodePng(readFileSync(src));
    const dims = resolveSlotDims(spec, "icon", {});
    if (width !== height || width % dims.width !== 0)
      out(
        {
          cmd: "derive",
          status: "icon_master_bad_size",
          detail: `icon master ${width}x${height}; need a square multiple of ${dims.width}`,
        },
        1,
      );
    // Full-bleed guard: reject a rounded/circular "sticker" mask (transparent corners). The store
    // applies its own rounding; the source must be edge-to-edge art or it double-rounds.
    const bleed = assertFullBleedIcon(data, width, height);
    if (!bleed.ok)
      out(
        {
          cmd: "derive",
          status: "icon_not_full_bleed",
          detail: `icon master has transparent/rounded corners (min corner alpha ${bleed.minAlpha} < ${bleed.threshold}) — the store rounds a SQUARE, full-bleed source. Re-generate edge-to-edge (openai/gpt-image, not gemini's sticker mask) or fill the corners.`,
        },
        1,
      );
    const scaled = boxDownscale(data, width, height, width / dims.width);
    const dst = stagePath(args.project, store, "icon", "icon.png");
    mkdirSync(path.dirname(dst), { recursive: true });
    writeFileSync(
      dst,
      encodePng({ width: scaled.width, height: scaled.height, data: scaled.data, colorType: 6 }),
    );
    derived.push({
      slot: "icon",
      from: rel(args.project, src),
      dims: { width: scaled.width, height: scaled.height },
      alpha: true,
      staged: rel(args.project, dst),
    });
  }
  if (args.featureGraphic) {
    const src = resolveMaster(args.project, args.featureGraphic);
    if (!existsSync(src))
      out({ cmd: "derive", status: "feature_graphic_master_missing", detail: src }, 1);
    const { width, height, data } = decodePng(readFileSync(src));
    const dims = resolveSlotDims(spec, "featureGraphic", {});
    const crop = coverCrop(data, width, height, dims.width, dims.height);
    const flat = flattenToRgb(crop.data, crop.width, crop.height);
    const dst = stagePath(args.project, store, "featureGraphic", "featureGraphic.png");
    mkdirSync(path.dirname(dst), { recursive: true });
    writeFileSync(
      dst,
      encodePng({ width: crop.width, height: crop.height, data: flat, colorType: 2 }),
    );
    derived.push({
      slot: "featureGraphic",
      from: rel(args.project, src),
      dims: { width: crop.width, height: crop.height },
      alpha: false,
      staged: rel(args.project, dst),
    });
  }
  if (!derived.length)
    out(
      {
        cmd: "derive",
        store,
        status: "nothing_to_derive",
        detail: "pass --icon and/or --feature-graphic",
      },
      1,
    );
  out({ cmd: "derive", store, derived }, 0);
}

function cmdPlace(args) {
  requireStore("place", args.store);
  const spec = loadSpec(args.store);
  const phoneKey = primaryScreenshotSlotKey(spec);
  const placed = [];
  for (const a of spec.assets ?? []) {
    if (a.inBinary) continue;
    const optIn = args.tablets && isTabletSlot(a);
    if (!a.required && !optIn) continue; // required slots + (opted-in) tablet slots
    const kind = classifySlot(a);
    const keepAlpha = a.alpha === true;
    const dest = placementPath(args.store, spec, a.key, LOCALE);
    if (kind === "derived") {
      // icon / featureGraphic — a single fixed-name file staged by `derive` (baked bands are for
      // screenshots, never these). Raw staging dir is the source of truth.
      const stageDir = path.join(args.project, SHOTS_DIR, args.store, a.key);
      const src = path.join(stageDir, path.basename(dest.file));
      if (!existsSync(src)) {
        placed.push({ slot: a.key, status: "no_staged_frames" });
        continue;
      }
      const n = normalizeInto(src, path.join(args.project, dest.file), !keepAlpha);
      placed.push({ slot: a.key, to: dest.file, flattened: n.flattened });
      continue;
    }
    // screenshots — prefer a baked marketing set; a reuse tablet slot with none of its own inherits the
    // phone captures (genuine portrait renders that satisfy the tablet dim rules).
    let src = sourceFramesFor(args.project, args.store, a.key);
    let reusedFrom = null;
    if (!src.files.length && tabletReuses(a) && phoneKey) {
      src = sourceFramesFor(args.project, args.store, phoneKey);
      reusedFrom = phoneKey;
    }
    if (!src.files.length) {
      placed.push({ slot: a.key, status: "no_staged_frames" });
      continue;
    }
    const destDir = path.join(args.project, dest.dir);
    mkdirSync(destDir, { recursive: true });
    const rawDir = path.join(args.project, SHOTS_DIR, args.store, reusedFrom ?? a.key);
    const placements = src.files.map((f, i) => {
      const dest = path.join(destDir, `${i + 1}.png`);
      normalizeInto(path.join(src.dir, f), dest, !keepAlpha);
      return { dest, source: path.join(rawDir, f), baked: src.baked };
    });
    recordPlacements(args.project, placements); // provenance + final-bytes digest per placed file
    placed.push({
      slot: a.key,
      to: dest.dir,
      count: src.files.length,
      flattened: !keepAlpha,
      baked: src.baked,
      ...(reusedFrom ? { reusedFrom } : {}),
    });
  }
  out(
    {
      cmd: "place",
      store: args.store,
      locale: LOCALE,
      placed,
      next: `node .playdreams/scripts/store-deploy.mjs validate --store ${args.store} --release new`,
    },
    0,
  );
}

// The alpha-allowing derived slot is the icon; assert it is FULL-BLEED (no rounded/transparent-corner
// sticker mask). RGB icons decode to opaque alpha and always pass; only a masked RGBA icon fails.
function iconBleedProblem(a, dir, files) {
  if (!(classifySlot(a) === "derived" && a.alpha === true)) return null;
  for (const f of files) {
    let decoded;
    try {
      decoded = decodePng(readFileSync(path.join(dir, f)));
    } catch {
      continue; // pngInfo already reports an unreadable file
    }
    const bleed = assertFullBleedIcon(decoded.data, decoded.width, decoded.height);
    if (!bleed.ok)
      return `${f} has transparent/rounded corners (min corner alpha ${bleed.minAlpha} < ${bleed.threshold}) — the store rounds a SQUARE, full-bleed source`;
  }
  return null;
}

function cmdCheck(args) {
  requireStore("check", args.store);
  const spec = loadSpec(args.store);
  const phoneKey = primaryScreenshotSlotKey(spec);
  const slots = [];
  const problems = [];
  for (const a of spec.assets ?? []) {
    const optIn = args.tablets && isTabletSlot(a);
    if (a.inBinary || (!a.required && !optIn)) continue;
    const kind = classifySlot(a);
    // Prefer a baked marketing set; a reuse tablet slot with none of its own is validated against the
    // phone captures it will inherit at place time.
    let src = sourceFramesFor(args.project, args.store, a.key);
    let reusedFrom = null;
    if (!src.files.length && tabletReuses(a) && phoneKey) {
      src = sourceFramesFor(args.project, args.store, phoneKey);
      reusedFrom = phoneKey;
    }
    const files = src.files.map((f) => {
      const info = pngInfo(readFileSync(path.join(src.dir, f)));
      return info
        ? { name: f, width: info.width, height: info.height, alpha: info.alpha }
        : { name: f };
    });
    const res = checkAsset(a, files);
    // Screenshots are staged as Godot's RGBA; `place` flattens them to the no-alpha form the store
    // requires, so an alpha finding on a screenshot slot is not a staging error. Everything place
    // CANNOT fix — dims, aspect, count — still fails, as does any alpha on a derived single-file slot
    // (the icon allows it, the feature graphic does not), whose staged form is already final.
    const slotProblems =
      kind === "screenshots" ? res.problems.filter((p) => !/alpha channel/.test(p)) : res.problems;
    const bleed = iconBleedProblem(a, src.dir, src.files);
    if (bleed) slotProblems.push(bleed);
    slots.push({
      slot: a.key,
      kind,
      count: files.length,
      baked: src.baked,
      ...(reusedFrom ? { reusedFrom } : {}),
      // Advisory only (never a problem): featuring/recommendation eligibility, e.g. Play's portrait set.
      ...(a.recommendation ? { recommendation: checkRecommendation(a, files) } : {}),
      ok: slotProblems.length === 0,
      problems: slotProblems,
    });
    for (const p of slotProblems) problems.push(`${a.key}: ${p}`);
  }
  out(
    { cmd: "check", store: args.store, ok: problems.length === 0, slots, problems },
    problems.length ? 1 : 0,
  );
}

// ---- bake (marketing band) --------------------------------------------------
// The shot id encoded in a staged frame name (`NN-<id>.png` from `capture`, or a bare name).
function shotIdOf(fileName) {
  return fileName.replace(/^\d+-/, "").replace(/\.png$/i, "");
}

// Per-shot caption: an explicit --manifest entry wins, then the shot list's marketing `benefit`, then
// its `label`, then the fallback. Keeps the band text tied to the same hook-first plan `capture` used.
function captionFor(fileName, shotsById, manifestMap, fallback) {
  const id = shotIdOf(fileName);
  const s = shotsById[id];
  return manifestMap?.[id] ?? s?.benefit ?? s?.label ?? fallback;
}

// A small label manifest: { labels: { id: text } } | { shots: [{ id, text|label }] } | flat { id: text }.
function loadManifestMap(p) {
  const raw = JSON.parse(readFileSync(p, "utf8"));
  if (Array.isArray(raw.shots))
    return Object.fromEntries(raw.shots.map((s) => [s.id, s.text ?? s.label]));
  if (raw.labels && typeof raw.labels === "object") return raw.labels;
  return raw;
}

// Merge CLI band overrides + an optional embedded font into a band-style object (over BAND_DEFAULTS in
// the baker). Only overrides are carried; everything unset falls back to the bold defaults.
function resolveBand(args) {
  const band = { ...args.band };
  if (args.font) {
    const f = fontToDataUri(resolveMaster(args.project, args.font));
    if (f) {
      band.fontDataUri = f.dataUri;
      band.fontMime = f.mime;
    }
  }
  return band;
}

function bakeSample(args, spec, browser, band, shotsById, manifestMap) {
  const slotKey = args.slot ?? primaryScreenshotSlotKey(spec);
  const rawDir = path.join(args.project, SHOTS_DIR, args.store, slotKey);
  const files = stagedFiles(args.project, args.store, slotKey);
  if (!files.length)
    out(
      {
        cmd: "bake",
        mode: "sample",
        store: args.store,
        status: "no_raw_frames",
        detail: `no staged screenshots in ${slotKey}; run \`capture\` first`,
      },
      1,
    );
  const chosen = args.shot ? (files.find((f) => shotIdOf(f) === args.shot) ?? files[0]) : files[0];
  const text = args.text ?? captionFor(chosen, shotsById, manifestMap, "YOUR HEADLINE");
  const outDir = path.join(args.project, MARKETING_DIR, "samples");
  mkdirSync(outDir, { recursive: true });
  const options = [];
  let failed = 0;
  // Two bold, contrasting presets; any explicit --band-* / --wave overrides apply on top of both.
  for (const [name, preset] of Object.entries(SAMPLE_PRESETS)) {
    const sampleBand = { ...preset, ...band };
    const outPng = path.join(outDir, `${args.store}-option${name}.png`);
    const r = bakeBandOnto({
      srcPng: path.join(rawDir, chosen),
      outPng,
      text,
      band: sampleBand,
      browser,
      pngInfoFn: pngInfo,
    });
    const capWarn = r.ok ? checkBandCap(r.height, sampleBand, bandCapFor(spec)).warning : null;
    if (r.ok)
      options.push({ option: name, text, band: sampleBand, out: path.resolve(r.outPath), capWarn });
    else {
      failed++;
      options.push({ option: name, status: "bake_failed", error: r.error });
    }
  }
  out(
    {
      cmd: "bake",
      mode: "sample",
      store: args.store,
      browser: { path: browser.path, kind: browser.kind },
      source: rel(args.project, path.join(rawDir, chosen)),
      options,
      failed,
      note: "approve option A or B, then bake the full set with the matching --band-color/--text-color/--wave",
    },
    failed ? 1 : 0,
  );
}

function cmdBake(args) {
  requireStore("bake", args.store);
  const browser = discoverBrowser();
  if (!browser)
    out({ cmd: "bake", store: args.store, status: "no_browser", detail: noBrowserHint() }, 1);
  const spec = loadSpec(args.store);
  const band = resolveBand(args);
  const sl = loadShotList(args.project);
  const shotsById = sl.ok ? Object.fromEntries(sl.shotList.shots.map((s) => [s.id, s])) : {};
  const manifestMap = args.manifest
    ? loadManifestMap(resolveMaster(args.project, args.manifest))
    : null;

  if (args.sample) return bakeSample(args, spec, browser, band, shotsById, manifestMap);

  // Bake every screenshots slot that has RAW captures — the phone slot + any fixed-size capture tablet
  // slot. Reuse tablet slots inherit the phone baked frames at place time, so skip them here.
  const slotsToBake = (spec.assets ?? []).filter((a) => {
    if (classifySlot(a) !== "screenshots") return false;
    if (args.slot) return a.key === args.slot;
    return !tabletReuses(a);
  });
  const baked = [];
  const warnings = new Set();
  let failed = 0;
  for (const a of slotsToBake) {
    const rawDir = path.join(args.project, SHOTS_DIR, args.store, a.key);
    const files = stagedFiles(args.project, args.store, a.key); // RAW only — never re-band a baked frame
    if (!files.length) continue;
    const outDir = path.join(args.project, MARKETING_DIR, args.store, a.key);
    mkdirSync(outDir, { recursive: true });
    for (const f of files) {
      if (args.shot && shotIdOf(f) !== args.shot) continue;
      const text = captionFor(f, shotsById, manifestMap, args.text ?? a.key);
      const r = bakeBandOnto({
        srcPng: path.join(rawDir, f),
        outPng: path.join(outDir, f),
        text,
        band,
        browser,
        pngInfoFn: pngInfo,
      });
      const cap = r.ok ? checkBandCap(r.height, band, bandCapFor(spec)) : null;
      if (cap?.warning) warnings.add(cap.warning);
      if (r.ok)
        baked.push({
          slot: a.key,
          file: f,
          text,
          dims: { width: r.width, height: r.height },
          out: rel(args.project, r.outPath),
        });
      else {
        failed++;
        baked.push({ slot: a.key, file: f, status: "bake_failed", error: r.error });
      }
    }
  }
  if (!baked.length)
    out(
      {
        cmd: "bake",
        store: args.store,
        status: "no_raw_frames",
        detail: "no staged screenshots to bake — run `capture` first",
      },
      1,
    );
  out(
    {
      cmd: "bake",
      store: args.store,
      browser: { path: browser.path, kind: browser.kind },
      baked,
      failed,
      warnings: [...warnings],
      next: `node .playdreams/scripts/marketing-shots.mjs place --store ${args.store}${args.tablets ? " --tablets" : ""}`,
    },
    failed ? 1 : 0,
  );
}

// ---- adaptive icon (Android launcher) ---------------------------------------
function parseHexRgb(s) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(s ?? "").trim());
  if (!m) throw new Error(`--bg-color must be #rrggbb; got "${s}"`);
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function readPngAt(project, p, what) {
  const abs = resolveMaster(project, p);
  if (!existsSync(abs)) out({ cmd: "adaptive", status: `${what}_missing`, detail: abs }, 1);
  const { width, height, data } = decodePng(readFileSync(abs));
  return { abs, width, height, data };
}

const ADAPTIVE_DIR = path.join("art", "marketing", "android");

// `adaptive build` — derive the two (optionally three) launcher layers from ONE approved master by
// SCALE + PLACEMENT only, so the geometry is arithmetic in code rather than a judgement call in a
// prompt. Writes a sidecar recording the master's sha256 so `check` can prove the freeze later.
function cmdAdaptiveBuild(args) {
  if (!args.icon)
    out(
      { cmd: "adaptive build", status: "icon_required", detail: "--icon <approved-master.png>" },
      1,
    );
  const master = readPngAt(args.project, args.icon, "icon_master");
  if (master.width !== master.height)
    out(
      {
        cmd: "adaptive build",
        status: "master_not_square",
        detail: `${master.width}x${master.height} — the launcher canvas is square; crop the master before approval, never after`,
      },
      1,
    );
  const fg = composeAdaptiveForeground(master.data, master.width, master.height, args.canvas);
  const rgb = args.bgColor
    ? parseHexRgb(args.bgColor)
    : sampleGroundColor(master.data, master.width, master.height);
  const bg = composeAdaptiveBackground(rgb, args.canvas);
  const dir = path.join(args.project, args.outDir ?? ADAPTIVE_DIR);
  mkdirSync(dir, { recursive: true });
  const n = args.canvas;
  const fgPath = path.join(dir, `adaptive_foreground_${n}x${n}.png`);
  const bgPath = path.join(dir, `adaptive_background_${n}x${n}.png`);
  writeFileSync(fgPath, encodePng({ width: n, height: n, data: fg.data, colorType: 6 }));
  writeFileSync(bgPath, encodePng({ width: n, height: n, data: bg.data, colorType: 6 }));
  const sidecar = {
    master: rel(args.project, master.abs),
    masterSha256: createHash("sha256").update(readFileSync(master.abs)).digest("hex"),
    masterDims: { width: master.width, height: master.height },
    backgroundColor: `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`,
    backgroundSource: args.bgColor ? "flag" : "sampled-ground",
    geometry: fg.geometry,
    builtAt: new Date().toISOString(),
  };
  writeFileSync(path.join(dir, "adaptive-icon.json"), `${JSON.stringify(sidecar, null, 2)}\n`);
  out(
    {
      cmd: "adaptive build",
      ...sidecar,
      foreground: rel(args.project, fgPath),
      background: rel(args.project, bgPath),
      note: `master scaled to exactly fill the ${ADAPTIVE_DP.viewport} dp viewport (${fg.geometry.viewportPx} px) and centred on the ${ADAPTIVE_DP.layer} dp canvas — the system's viewport crop returns it unchanged`,
      next: `node .playdreams/scripts/marketing-shots.mjs adaptive check --foreground ${rel(args.project, fgPath)} --background ${rel(args.project, bgPath)} --icon ${rel(args.project, master.abs)}`,
    },
    0,
  );
}

// `adaptive check` — audit the layers the way the DEVICE composites them. Exit 1 on any fail-severity
// finding. This catches what the Tier 0 manifest gate and Tier 0.5 package audit structurally cannot:
// both of those see well-formed, correctly-packaged PNGs in every one of these failure modes.
function cmdAdaptiveCheck(args) {
  if (!args.foreground || !args.background)
    out(
      {
        cmd: "adaptive check",
        status: "layers_required",
        detail:
          "--foreground <png> --background <png> [--monochrome <png>] [--icon <approved-master.png>]",
      },
      1,
    );
  const layers = {
    foreground: readPngAt(args.project, args.foreground, "foreground"),
    background: readPngAt(args.project, args.background, "background"),
  };
  if (args.monochrome) layers.monochrome = readPngAt(args.project, args.monochrome, "monochrome");
  if (args.icon) layers.master = readPngAt(args.project, args.icon, "icon_master");
  const res = checkAdaptiveLayers(layers);
  out(
    {
      cmd: "adaptive check",
      ok: res.ok,
      geometry: res.geometry,
      findings: res.findings,
      checked: {
        foreground: rel(args.project, layers.foreground.abs),
        background: rel(args.project, layers.background.abs),
        monochrome: layers.monochrome ? rel(args.project, layers.monochrome.abs) : null,
        master: layers.master ? rel(args.project, layers.master.abs) : null,
      },
    },
    res.ok ? 0 : 1,
  );
}

function cmdAdaptive(args) {
  if (args.sub === "build") cmdAdaptiveBuild(args);
  else if (args.sub === "check") cmdAdaptiveCheck(args);
  else
    out(
      { cmd: "adaptive", error: "usage", detail: "adaptive build | adaptive check", got: args.sub },
      1,
    );
}

// ---- CLI --------------------------------------------------------------------
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const args = parseArgs(process.argv.slice(2));
  try {
    if (args.cmd === "plan") cmdPlan(args);
    else if (args.cmd === "capture") cmdCapture(args);
    else if (args.cmd === "derive") cmdDerive(args);
    else if (args.cmd === "bake") cmdBake(args);
    else if (args.cmd === "place") cmdPlace(args);
    else if (args.cmd === "check") cmdCheck(args);
    else if (args.cmd === "adaptive") cmdAdaptive(args);
    else
      out(
        {
          error: "usage",
          detail: "commands: plan | capture | derive | bake | place | check | adaptive build|check",
          got: args.cmd,
        },
        1,
      );
  } catch (e) {
    out({ error: "crash", detail: String((e && e.message) || e) }, 1);
  }
}
