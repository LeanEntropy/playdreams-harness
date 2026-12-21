// Shared blank/low-variance frame gate — used by the Godot capture runner
// (run-capture.mjs) and the web capture runner (run-web-capture.mjs). Given a flat
// RGBA buffer (stride 4, e.g. png-codec.mjs's decodePng(...).data), fails a near-empty
// or near-uniform frame — catches "screenshot captured but the frame is black/empty"
// that a path-only check cannot. Pure (no I/O) so it unit-tests without decoding a
// real PNG.
import { readFileSync } from "node:fs";
import { decodePng } from "./png-codec.mjs";
export function pixelVerdict(rgba, opts = {}) {
  const minNonTransparent = opts.minNonTransparent ?? 256;
  const minVariance = opts.minVariance ?? 8;
  const minBuckets = opts.minBuckets ?? 3;
  let nonTransparent = 0,
    sum = 0,
    sumSq = 0;
  const buckets = new Set();
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    nonTransparent++;
    const r = rgba[i],
      g = rgba[i + 1],
      b = rgba[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += lum;
    sumSq += lum * lum;
    // Quantize to 3 bits/channel so near-identical colors collapse to one bucket.
    buckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
  }
  const variance = nonTransparent > 0 ? sumSq / nonTransparent - (sum / nonTransparent) ** 2 : 0;
  const distinctBuckets = buckets.size;
  let ok = true,
    reason = "ok";
  if (nonTransparent <= minNonTransparent) {
    ok = false;
    reason = `near-empty frame: ${nonTransparent} non-transparent px`;
  } else if (variance <= minVariance && distinctBuckets <= minBuckets) {
    ok = false;
    reason = `uniform frame: variance ${variance.toFixed(1)}, ${distinctBuckets} color buckets`;
  }
  return { ok, nonTransparent, variance, distinctBuckets, reason };
}

// Read + decode a PNG file and run pixelVerdict on it. FAILS CLOSED: an
// unreadable or undecodable file returns { ok:false, undecodable:true } — a
// runtime gate must never silently pass. (The old optional-pngjs path treated
// "decoder unavailable" as ok; the bundled zero-dep decoder in png-codec.mjs
// removes that environment gap, so any remaining failure is a real one.)
// readFn/decodeFn are injectable for tests.
export function judgePngFile(
  pngPath,
  { readFn = readFileSync, decodeFn = decodePng, ...opts } = {},
) {
  let decoded;
  try {
    decoded = decodeFn(readFn(pngPath));
  } catch (e) {
    return {
      ok: false,
      undecodable: true,
      reason: `undecodable screenshot (fail closed): ${String(e.message || e)}`,
    };
  }
  return pixelVerdict(decoded.data, opts);
}
