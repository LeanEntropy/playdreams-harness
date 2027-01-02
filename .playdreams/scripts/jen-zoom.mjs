#!/usr/bin/env node
// jen-zoom — the two image operations a screenshot review needs and a full-frame glance cannot
// give: the ethos's own "Can I see this at 64px" silhouette test, and a cropped-and-enlarged
// region for seams, pixel edges and glyph shapes. Zero dependencies: png-codec.mjs + cropFrame.
//
//   node jen-zoom.mjs --in <png> --fit 64 [--box x,y,w,h] [--out <png>]
//       downscale the frame (or the box) so its LONGER side is 64 px — box-filter average, so a
//       1px detail that vanishes here vanishes on a phone. Output: <name>.fit64.png.
//   node jen-zoom.mjs --in <png> --box x,y,w,h --scale <1..8> [--out <png>]
//       crop and enlarge, NEAREST-NEIGHBOUR: pixel edges stay edges. Right for seams, sprite
//       outlines, icon glyphs; wrong for judging anti-aliased UI text (nearest exaggerates the
//       AA stair-steps — judge text at 1:1, i.e. --scale 1, or with --fit).
//       Output: <name>.x<X>y<Y>w<W>h<H>s<S>.png.
//
// Without --out, output goes to <root>/.playdreams/var/jen/zoom/ (root = this harness install,
// override with --root). PNG input only — the format is sniffed from the bytes, and a JPEG/GIF/
// WebP input fails with the conversion to run, whatever its extension says.
//
// The ABSOLUTE output path is the LAST stdout line (the run-capture.mjs contract); the verdict
// line prints before it. A box outside the image (or a usage error) is a `fail` (exit 1) naming
// the image size, and writes nothing; a missing input PNG is `absent` (exit 3). Not a gate — an
// offer to Jen — but its refusals still speak the verdict.mjs contract.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cropFrame } from "./footage-pixels.mjs";
import { sniffImageFormat } from "./image-bytes.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { absent, report, verdict } from "./verdict.mjs";

export function parseBox(spec) {
  const parts = String(spec ?? "")
    .split(",")
    .map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n)))
    throw new Error(`--box wants x,y,w,h as four integers, got "${spec}"`);
  const [x, y, w, h] = parts;
  return { x, y, w, h };
}

function assertInside(frame, box) {
  const ok =
    box.w > 0 &&
    box.h > 0 &&
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.w <= frame.width &&
    box.y + box.h <= frame.height;
  if (!ok)
    throw new Error(
      `box ${box.x},${box.y},${box.w},${box.h} is outside the ${frame.width}x${frame.height} image`,
    );
}

// Area-weighted box filter: every output pixel is the mean of the source area it covers, with
// fractional edge pixels weighted by their overlap — exact for integer ratios, correct otherwise.
export function fitBoxFilter(frame, fit) {
  const longer = Math.max(frame.width, frame.height);
  const ratio = longer / fit;
  const width = Math.max(1, Math.round(frame.width / ratio));
  const height = Math.max(1, Math.round(frame.height / ratio));
  const sx = frame.width / width;
  const sy = frame.height / height;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let oy = 0; oy < height; oy++) {
    const y0 = oy * sy;
    const y1 = y0 + sy;
    for (let ox = 0; ox < width; ox++) {
      const x0 = ox * sx;
      const x1 = x0 + sx;
      const acc = [0, 0, 0, 0];
      let area = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
          const w = wy * (Math.min(x + 1, x1) - Math.max(x, x0));
          const i = (y * frame.width + x) * 4;
          for (let c = 0; c < 4; c++) acc[c] += frame.data[i + c] * w;
          area += w;
        }
      }
      const o = (oy * width + ox) * 4;
      for (let c = 0; c < 4; c++) data[o + c] = Math.round(acc[c] / area);
    }
  }
  return { width, height, data };
}

export function enlargeNearest(frame, scale) {
  const width = frame.width * scale;
  const height = frame.height * scale;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < width; x++) {
      const si = (sy * frame.width + Math.floor(x / scale)) * 4;
      data.set(frame.data.subarray(si, si + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

// One entry for both modes: optional crop, then fit (box filter) or scale (nearest).
export function zoom(frame, { box = null, fit = null, scale = null } = {}) {
  let f = frame;
  if (box) {
    assertInside(frame, box);
    f = cropFrame(frame, box);
  }
  if (fit != null) return fitBoxFilter(f, fit);
  if (scale != null) return enlargeNearest(f, scale);
  return f;
}

// Default output lives in the gitignored var tree, never beside the source (a source in the game
// dir or a capture folder must not grow zoom siblings that get swept into a commit).
export const ZOOM_DIR = join(".playdreams", "var", "jen", "zoom");

function defaultOut(inPath, root, { box, fit, scale }) {
  const name = basename(inPath);
  const stem = join(root, ZOOM_DIR, name.slice(0, name.length - extname(name).length));
  if (fit != null) return `${stem}.fit${fit}.png`;
  return `${stem}.x${box.x}y${box.y}w${box.w}h${box.h}s${scale}.png`;
}

// Sniff the real format from the bytes (the extension lies: FLUX/RunComfy write JPEG under .png).
// Zero-dep means no JPEG/GIF/WebP decoder — name the conversion instead of "bad signature".
function assertPng(bytes) {
  const fmt = sniffImageFormat(bytes);
  if (fmt === "png") return;
  const what = fmt
    ? `${fmt === "jpeg" ? "JPEG" : fmt.toUpperCase()} bytes`
    : "not a recognised image";
  throw new Error(
    `input is ${what}; jen-zoom reads PNG only — convert it to PNG first (e.g. \`ffmpeg -i <in> <out>.png\` or \`magick <in> <out>.png\`)`,
  );
}

// Returns { verdict, outPath } — the caller prints the verdict line, then the path (last).
export function main(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const fail = (reason) => ({ verdict: verdict({ status: "fail", reason }), outPath: null });
  const inPath = flag("in");
  if (!inPath)
    return fail(
      "usage: jen-zoom.mjs --in <png> (--fit N [--box x,y,w,h] | --box x,y,w,h --scale 1..8) [--out <png>] [--root <dir>]",
    );
  if (!existsSync(inPath))
    return { verdict: absent(`input PNG not on disk: ${resolve(inPath)}`), outPath: null };
  try {
    const box = flag("box") ? parseBox(flag("box")) : null;
    const fit = flag("fit") != null ? Number(flag("fit")) : null;
    const scale = flag("scale") != null ? Number(flag("scale")) : null;
    if (fit != null && (!Number.isInteger(fit) || fit < 8))
      return fail("--fit wants an integer >= 8");
    if (fit == null) {
      if (!box) return fail("--scale mode needs --box x,y,w,h");
      if (!Number.isInteger(scale) || scale < 1 || scale > 8)
        return fail("--scale wants an integer from 1 to 8");
    }
    const bytes = readFileSync(inPath);
    assertPng(bytes);
    const frame = decodePng(bytes);
    const out = zoom(frame, { box, fit, scale });
    const root = resolve(flag("root") ?? HARNESS_ROOT);
    const outPath = resolve(flag("out") ?? defaultOut(resolve(inPath), root, { box, fit, scale }));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, encodePng(out));
    const v = verdict({
      status: "pass",
      checked: 1,
      of: 1,
      unit: "frame(s)",
      detail: `${frame.width}x${frame.height} -> ${out.width}x${out.height}`,
    });
    return { verdict: v, outPath };
  } catch (e) {
    return fail(e.message);
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const { verdict: v, outPath } = main(process.argv.slice(2));
  const code = report("jen-zoom", v);
  if (outPath) console.log(outPath);
  process.exit(code);
}
