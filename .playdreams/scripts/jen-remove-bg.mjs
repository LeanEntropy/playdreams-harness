import "./lib/script-run.mjs";
// jen-remove-bg — cut a generated image out of its background: a flat-key colour key, or the
// soft-FX luma alpha.
//   node .playdreams/scripts/jen-remove-bg.mjs <in.png> <out.png> [#key] [tolerance]
//        [--from-border [--holes <px>] [--min-border <0..1>] [--speck <px>]] [--alpha-from-luma]
//        [--defringe-only]
// --from-border keys only the key colour CONNECTED TO THE FRAME EDGE (lib/border-key.mjs): key-
// coloured pixels enclosed by the art survive, opaque islands under --speck px are dropped (default:
// 0.005% of the pixels, at least 4; the count is reported), and an image whose border is not
// mostly the key colour, or is already transparent, is refused with a reason (--min-border lowers
// the bar). --holes also
// clears enclosed key regions of at least that many px. --alpha-from-luma is for a monochrome
// effect drawn white on pure black (lib/luma-alpha.mjs states its colour-space and blend
// assumptions); no key colour is used. Without a flag the global colour key is unchanged.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { recordDerived } from "./art-derive-record.mjs";
import { recordRoot } from "./art-registry-record.mjs";
import { cliWritePath } from "./art-write-root.mjs";
import { flatKeyColorFor, loadJenConfig } from "./jen-config.mjs";
import { keyFromBorder } from "./lib/border-key.mjs";
import { defringe } from "./lib/defringe.mjs";
import { parseHex } from "./lib/hex-rgb.mjs";
import { alphaFromLuma } from "./lib/luma-alpha.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

export function hexToRgb(hex) {
  const rgb = parseHex(hex);
  if (!rgb) throw new Error(`"${hex}" is not a colour: write it as #RRGGBB or #RGB`);
  return rgb;
}

export function keyOut(rgba, _width, _height, key, tolerance) {
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const dr = out[i] - key.r,
      dg = out[i + 1] - key.g,
      db = out[i + 2] - key.b;
    if (Math.sqrt(dr * dr + dg * dg + db * db) <= tolerance) out[i + 3] = 0;
  }
  return out;
}

// Bounding box of all non-transparent pixels (alpha != 0); null if fully transparent.
// Godot 4.6's PNG importer silently crashes (exit 127, no backtrace) on large fully-
// transparent margins, aborting the WHOLE project import — so we crop to this box.
export function alphaBBox(rgba, width, height) {
  let minX = width,
    minY = height,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

// Crop an RGBA buffer to `box` grown by `pad` px (clamped to image bounds).
export function cropRgba(rgba, width, height, box, pad = 0) {
  const minX = Math.max(0, box.minX - pad),
    minY = Math.max(0, box.minY - pad);
  const maxX = Math.min(width - 1, box.maxX + pad),
    maxY = Math.min(height - 1, box.maxY + pad);
  const w = maxX - minX + 1,
    h = maxY - minY + 1;
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const src = ((minY + y) * width + minX) * 4;
    rgba.copy(out, y * w * 4, src, src + w * 4);
  }
  return { data: out, width: w, height: h };
}

// Resolve the SAME key color the generator painted. Defaulting to the bare constant was a live bug:
// with JEN_FLATKEY_COLOR=#00FF00 the prompt asked for green while this stripped magenta, so the keyer
// removed nothing AND the auto-crop found no margin to tighten. `family` picks the per-backend entry
// (the generator resolves it the same way); config is read only when no explicit color is passed.
export function resolveKeyColor(keyColor, { family, root = ".", cfg } = {}) {
  if (keyColor) return keyColor;
  return flatKeyColorFor(family, cfg ?? loadJenConfig(root));
}

export async function removeBackground(
  inPath,
  outPath,
  {
    keyColor,
    tolerance = 40,
    crop = true,
    pad = 2,
    family,
    root = ".",
    cfg,
    defringe: finish = true,
    fromBorder = false,
    holes = 0,
    minBorderShare,
    speck,
    alphaFromLuma: luma = false,
    onKeyed, // (stats) => void: the border key's { share, cleared, holes, specks, speck }
  } = {},
) {
  const png = decodePng(readFileSync(inPath)); // bundled zero-dep codec (png-codec.mjs)
  let keyed;
  if (luma) keyed = alphaFromLuma(png.data, png.width, png.height);
  else {
    const key = hexToRgb(resolveKeyColor(keyColor, { family, root, cfg }));
    if (fromBorder) {
      const r = keyFromBorder(png.data, png.width, png.height, key, {
        tolerance,
        holes,
        minBorderShare,
        speck,
      });
      const { data: _d, ...stats } = r;
      onKeyed?.(stats);
      keyed = r.data;
    } else keyed = keyOut(png.data, png.width, png.height, key, tolerance);
    // The FINISH: the tolerance key leaves the key-cast anti-aliased fringe (and any black soft
    // rim from the source) on the edge — the shared edge-band defringe despills it against the
    // SAME key. Not for luma alpha: its soft edge IS the effect.
    if (finish) keyed = defringe(keyed, png.width, png.height, { key });
  }
  let data = keyed,
    width = png.width,
    height = png.height;
  // Auto-crop to the alpha bbox: tighter sprite AND avoids the Godot importer crash.
  if (crop) {
    const box = alphaBBox(keyed, width, height);
    if (box) ({ data, width, height } = cropRgba(keyed, width, height, box, pad));
  }
  // write-root: outPath is cliWritePath-checked at the CLI entry (the only caller)
  writeFileSync(outPath, encodePng({ width, height, data }));
  return outPath;
}

// Crop dead transparent margins WITHOUT chroma-keying. The native-alpha path (gpt-image-2
// background:"transparent") needs the crop but must never be keyed — keying it would delete
// legitimate key-colored pixels inside the subject. Measured native margins ran 10.5%-37.3%, well
// inside the range that crashes Godot 4.6's PNG importer, so this is not cosmetic. Returns the
// cropped RGBA + whether anything was trimmed; pure, so callers can crop bytes before writing.
export function cropAlphaMargins({ data, width, height }, pad = 2) {
  const box = alphaBBox(data, width, height);
  if (!box) return { data, width, height, cropped: false };
  const c = cropRgba(data, width, height, box, pad);
  return { ...c, cropped: c.width !== width || c.height !== height };
}

export async function cropTransparentMargins(inPath, outPath, { pad = 2 } = {}) {
  const png = decodePng(readFileSync(inPath));
  const out = cropAlphaMargins(png, pad);
  // write-root: outPath is cliWritePath-checked at the CLI entry (the only caller)
  writeFileSync(outPath, encodePng({ width: out.width, height: out.height, data: out.data }));
  return outPath;
}

// The finish ALONE, no keying — for a cutout made elsewhere (a learned matte such as rembg
// isnet-anime): its soft black or key-tinted rim gets the same edge-band defringe the keyer applies.
export async function defringeFile(inPath, outPath, { keyColor, family, root = ".", cfg } = {}) {
  const key = hexToRgb(resolveKeyColor(keyColor, { family, root, cfg }));
  const png = decodePng(readFileSync(inPath));
  const data = defringe(png.data, png.width, png.height, { key });
  // write-root: outPath is cliWritePath-checked at the CLI entry (the only caller)
  writeFileSync(outPath, encodePng({ width: png.width, height: png.height, data }));
  return outPath;
}

const VALUE_FLAGS = new Set(["--holes", "--min-border", "--speck"]);
const SWITCHES = new Set(["--defringe-only", "--from-border", "--alpha-from-luma"]);

/** argv -> { positional, flags } or { bad }. */
export function parseCli(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (SWITCHES.has(a)) flags[a] = true;
    else if (VALUE_FLAGS.has(a)) {
      const v = Number(args[++i]);
      if (!Number.isFinite(v) || v < 0) return { bad: `${a} needs a non-negative number` };
      flags[a] = v;
    } else if (a.startsWith("--")) return { bad: `unknown option ${a}` };
    else positional.push(a);
  }
  return { positional, flags };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const parsed = parseCli(process.argv.slice(2));
  if (parsed.bad) {
    console.error(`[jen-remove-bg] ${parsed.bad}`);
    process.exit(2); // usage error
  }
  const { positional, flags } = parsed;
  const finishOnly = Boolean(flags["--defringe-only"]);
  const [inP, outP, hex, tol = "40"] = positional;
  // No hex argument => resolve the configured key color, same as the library default.
  if (inP && outP) {
    let dest;
    try {
      dest = cliWritePath(outP); // the cwd's checkout only (art-write-root.mjs)
    } catch (e) {
      console.error(`[jen-remove-bg] ${e.code ?? "REFUSED"}: ${e.message}`);
      process.exit(2);
    }
    const opts = {
      keyColor: hex,
      tolerance: Number(tol),
      fromBorder: Boolean(flags["--from-border"]),
      holes: flags["--holes"] ?? 0,
      minBorderShare: flags["--min-border"],
      speck: flags["--speck"], // undefined = the auto threshold (unchanged default)
      alphaFromLuma: Boolean(flags["--alpha-from-luma"]),
      onKeyed: (s) =>
        console.error(
          `[jen-remove-bg] dropped ${s.specks} speck pixel(s) in islands under ${s.speck}px` +
            " (--speck <px> sets it; 0 keeps all)",
        ),
    };
    (finishOnly ? defringeFile(inP, dest, { keyColor: hex }) : removeBackground(inP, dest, opts))
      .then((p) => {
        // The cutout's source is its input: the registry links parent -> child (art-derive-record).
        const op = finishOnly ? "defringe" : opts.alphaFromLuma ? "alpha-from-luma" : "remove-bg";
        recordDerived(recordRoot(), { file: p, from: inP, tool: "jen-remove-bg", op });
        console.log(p);
      })
      .catch((e) => {
        // A refusal (the border is not the key colour) says why; nothing is written.
        console.error(`[jen-remove-bg] ${e.message}`);
        process.exit(2);
      });
  }
}
