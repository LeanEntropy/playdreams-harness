#!/usr/bin/env node
// Structural validation of a baked surface set. Every claim the bake makes about its own
// output is checked here in code rather than asserted in prose (doctrine #8): tileability
// is MEASURED at the wrap, the normal map is checked for unit length and outward Z, the ORM
// channels are checked for range and semantics, and mip-safety is checked by actually
// downsampling and watching the averaged normal shorten.
//
//   node surface-validate.mjs --dir <bakeDir> [--surface <id>]
//
// Exit 0 = every check passed on every surface found; 1 = a check failed or nothing found.
import "./lib/script-run.mjs";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { decodePng } from "./png-codec.mjs";

// --- normal map ----------------------------------------------------------------

// A tangent-space normal decodes to a UNIT vector with a positive Z. 8-bit quantization
// alone perturbs the length by at most ~0.0035, so a tolerance of 0.02 leaves room for
// rounding and none for a wrongly-packed or sRGB-mangled map.
export function checkNormal(png, { tol = 0.02 } = {}) {
  const { data } = png;
  const n = data.length / 4;
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  let sum = 0;
  let offUnit = 0;
  let negZ = 0;
  for (let i = 0; i < n; i++) {
    const x = (data[i * 4] / 255) * 2 - 1;
    const y = (data[i * 4 + 1] / 255) * 2 - 1;
    const z = (data[i * 4 + 2] / 255) * 2 - 1;
    const len = Math.sqrt(x * x + y * y + z * z);
    if (len < min) min = len;
    if (len > max) max = len;
    sum += len;
    if (Math.abs(len - 1) > tol) offUnit++;
    if (z <= 0) negZ++;
  }
  return {
    ok: offUnit === 0 && negZ === 0,
    minLen: min,
    maxLen: max,
    meanLen: sum / n,
    offUnit,
    negZ,
    tol,
  };
}

// --- ORM -----------------------------------------------------------------------

function channelStats(data, offset) {
  const n = data.length / 4;
  let min = 255;
  let max = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = data[i * 4 + offset];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { min: min / 255, max: max / 255, mean: sum / n / 255 };
}

// Range is structurally guaranteed by an 8-bit encoding, so the real checks are SEMANTIC:
// occlusion must be mostly open (a map that is dark everywhere double-darkens the albedo),
// roughness must not be pinned at a constant (that is a flat map, not a material), and
// metallic must be near-binary — a conductor is metal or it is not; intermediate metallic
// is a well-known PBR authoring error outside of a transition texel.
export function checkOrm(png, { maxFlatSpread = 0.02, maxMidMetallic = 0.25 } = {}) {
  const { data } = png;
  const occlusion = channelStats(data, 0);
  const roughness = channelStats(data, 1);
  const metallic = channelStats(data, 2);
  const n = data.length / 4;
  let mid = 0;
  for (let i = 0; i < n; i++) {
    const m = data[i * 4 + 2] / 255;
    if (m > 0.15 && m < 0.85) mid++;
  }
  const midMetallicFraction = mid / n;
  const notes = [];
  if (occlusion.mean < 0.5) notes.push(`occlusion mean ${occlusion.mean.toFixed(3)} < 0.5 (dark)`);
  if (roughness.max - roughness.min < maxFlatSpread)
    notes.push(`roughness is flat (spread ${(roughness.max - roughness.min).toFixed(4)})`);
  if (midMetallicFraction > maxMidMetallic)
    notes.push(`${(midMetallicFraction * 100).toFixed(1)}% of texels have intermediate metallic`);
  return { ok: notes.length === 0, occlusion, roughness, metallic, midMetallicFraction, notes };
}

// --- seam ----------------------------------------------------------------------

// Tileability, measured rather than asserted. The mean absolute RGB step across the WRAP
// is compared with the mean absolute step between INTERIOR neighbours. A seamless texture
// makes the wrap an ordinary neighbour pair, so the ratio sits near 1; a seam is a
// discontinuity and the ratio blows up. Comparing against the texture's OWN interior
// gradient is what makes the test work on both a smooth surface and a noisy one.
//
// PER AXIS, deliberately: an anisotropic surface (brushed metal — slow in u, fast in v)
// has a much larger vertical gradient than horizontal one, so pooling both wraps against a
// horizontal-only baseline reports a seam where there is none. The column wrap is judged
// against the horizontal interior gradient and the row wrap against the vertical one.
// QUANTILES, not means: 8-bit deltas are integers, so a 256-bin histogram gives exact
// percentiles in O(n) with no sort. The mean is the wrong statistic here — a texture that
// is mostly smooth with rare hard edges (a rust boundary, a mortar joint) lets a handful of
// edge texels dominate a 512-sample wrap mean while the 260k-sample interior mean absorbs
// them, reporting a seam that is not there. A REAL seam shifts the whole wrap distribution.
function hist(add) {
  const bins = new Int32Array(256);
  let n = 0;
  add((d) => {
    bins[d]++;
    n++;
  });
  const q = (p) => {
    let acc = 0;
    const target = p * n;
    for (let i = 0; i < 256; i++) {
      acc += bins[i];
      if (acc >= target) return i;
    }
    return 255;
  };
  return { p50: q(0.5), p90: q(0.9), p99: q(0.99), n };
}

// The control is the wrap's IMMEDIATE NEIGHBOURS (columns 0-1 and w-2..w-1), not the whole
// image. The wrap is a 1-D line of texels; a whole-image average is a 2-D sample, and any
// feature the edge line happens to cut (a rust boundary, a mortar course) is then
// over-represented in the numerator and diluted in the denominator. The adjacent lines
// carry the same content as the wrap line, so a raised ratio can only mean a discontinuity.
function axisSeam(png, horizontal) {
  const { width: w, height: h, data } = png;
  const px = (x, y, c) => data[(y * w + x) * 4 + c];
  const wrap = hist((push) => {
    if (horizontal)
      for (let y = 0; y < h; y++)
        for (let c = 0; c < 3; c++) push(Math.abs(px(w - 1, y, c) - px(0, y, c)));
    else
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 3; c++) push(Math.abs(px(x, h - 1, c) - px(x, 0, c)));
  });
  const interior = hist((push) => {
    if (horizontal)
      for (let y = 0; y < h; y++)
        for (let c = 0; c < 3; c++) {
          push(Math.abs(px(0, y, c) - px(1, y, c)));
          push(Math.abs(px(w - 2, y, c) - px(w - 1, y, c)));
        }
    else
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 3; c++) {
          push(Math.abs(px(x, 0, c) - px(x, 1, c)));
          push(Math.abs(px(x, h - 2, c) - px(x, h - 1, c)));
        }
  });
  // +0.5 on both sides: integer deltas of 0 are common on a smooth map, and 1/0 must not
  // read as an infinite seam.
  const r = (a, b) => (a + 0.5) / (b + 0.5);
  return {
    wrap,
    interior,
    ratio50: r(wrap.p50, interior.p50),
    ratio90: r(wrap.p90, interior.p90),
  };
}

export function checkSeam(png, { maxRatio = 1.5 } = {}) {
  const x = axisSeam(png, true);
  const y = axisSeam(png, false);
  const ratio = Math.max(x.ratio50, x.ratio90, y.ratio50, y.ratio90);
  return { ok: ratio <= maxRatio, x, y, ratio, maxRatio };
}

// --- mip safety ----------------------------------------------------------------

// The defect the upstream forge engineered around: a normal map whose detail is finer than
// a texel averages toward (0,0,0) as the mip chain shortens, and the surface goes flat or
// worse, noisy-flat. Box-downsample the DECODED VECTORS (not the bytes) and watch the mean
// UNNORMALIZED length. A band-limited map keeps most of its length; an aliased one collapses.
export function checkMipSafety(png, { levels = 3, minMeanLength = 0.9 } = {}) {
  const { width: w, height: h, data } = png;
  let size = w;
  if (w !== h) throw new Error(`mip check expects a square map, got ${w}x${h}`);
  let vec = new Float64Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    vec[i * 3] = (data[i * 4] / 255) * 2 - 1;
    vec[i * 3 + 1] = (data[i * 4 + 1] / 255) * 2 - 1;
    vec[i * 3 + 2] = (data[i * 4 + 2] / 255) * 2 - 1;
  }
  const chain = [];
  for (let l = 0; l < levels && size > 1; l++) {
    const half = size >> 1;
    const next = new Float64Array(half * half * 3);
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        for (let c = 0; c < 3; c++) {
          const a = vec[(y * 2 * size + x * 2) * 3 + c];
          const b = vec[(y * 2 * size + x * 2 + 1) * 3 + c];
          const d = vec[((y * 2 + 1) * size + x * 2) * 3 + c];
          const e = vec[((y * 2 + 1) * size + x * 2 + 1) * 3 + c];
          next[(y * half + x) * 3 + c] = (a + b + d + e) / 4;
        }
      }
    }
    vec = next;
    size = half;
    let sum = 0;
    for (let i = 0; i < size * size; i++) {
      const x = vec[i * 3];
      const y = vec[i * 3 + 1];
      const z = vec[i * 3 + 2];
      sum += Math.sqrt(x * x + y * y + z * z);
    }
    chain.push({ level: l + 1, size, meanLength: sum / (size * size) });
  }
  const worst = chain.length ? Math.min(...chain.map((c) => c.meanLength)) : 1;
  return { ok: worst >= minMeanLength, chain, worst, minMeanLength };
}

// --- set-level runner ------------------------------------------------------------

const read = (p) => decodePng(readFileSync(p));

// Validate one <surface>_{albedo,normal,orm}.png triple in `dir`.
export function validateSurfaceSet(dir, surface, opts = {}) {
  const albedo = read(join(dir, `${surface}_albedo.png`));
  const normal = read(join(dir, `${surface}_normal.png`));
  const orm = read(join(dir, `${surface}_orm.png`));
  const checks = {
    normal: checkNormal(normal, opts.normal),
    orm: checkOrm(orm, opts.orm),
    seamAlbedo: checkSeam(albedo, opts.seam),
    seamNormal: checkSeam(normal, opts.seam),
    seamOrm: checkSeam(orm, opts.seam),
    mip: checkMipSafety(normal, opts.mip),
  };
  return { surface, ok: Object.values(checks).every((c) => c.ok), checks };
}

// Every surface with an _albedo.png in `dir`.
export function surfacesIn(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith("_albedo.png"))
    .map((f) => basename(f, "_albedo.png"))
    .sort();
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dir = flag("dir");
  if (!dir) {
    console.error("usage: node surface-validate.mjs --dir <bakeDir> [--surface <id>]");
    process.exit(1);
  }
  const only = flag("surface");
  const ids = (only ? [only] : surfacesIn(dir)).filter(Boolean);
  if (!ids.length) {
    console.error(`[X] no baked surfaces found in ${dir}`);
    process.exit(1);
  }
  let allOk = true;
  for (const id of ids) {
    const r = validateSurfaceSet(dir, id);
    allOk = allOk && r.ok;
    console.log(`${r.ok ? "[V]" : "[X]"} ${id}`);
    const c = r.checks;
    console.log(
      `    normal : len ${c.normal.minLen.toFixed(4)}..${c.normal.maxLen.toFixed(4)} mean ${c.normal.meanLen.toFixed(5)} | off-unit ${c.normal.offUnit} | z<=0 ${c.normal.negZ}`,
    );
    console.log(
      `    orm    : ao ${c.orm.occlusion.min.toFixed(3)}..${c.orm.occlusion.max.toFixed(3)} mean ${c.orm.occlusion.mean.toFixed(3)} | rough ${c.orm.roughness.min.toFixed(3)}..${c.orm.roughness.max.toFixed(3)} | metal ${c.orm.metallic.min.toFixed(3)}..${c.orm.metallic.max.toFixed(3)} mid ${(c.orm.midMetallicFraction * 100).toFixed(1)}%${c.orm.notes.length ? ` | ${c.orm.notes.join("; ")}` : ""}`,
    );
    for (const [k, s] of [
      ["albedo", c.seamAlbedo],
      ["normal", c.seamNormal],
      ["orm", c.seamOrm],
    ])
      console.log(
        `    seam-${k.padEnd(6)}: x p50 ${s.x.wrap.p50}/${s.x.interior.p50}=${s.x.ratio50.toFixed(2)} p90 ${s.x.wrap.p90}/${s.x.interior.p90}=${s.x.ratio90.toFixed(2)} | y p50 ${s.y.wrap.p50}/${s.y.interior.p50}=${s.y.ratio50.toFixed(2)} p90 ${s.y.wrap.p90}/${s.y.interior.p90}=${s.y.ratio90.toFixed(2)} (max ${s.maxRatio})`,
      );
    console.log(
      `    mip    : ${c.mip.chain.map((m) => `${m.size}px ${m.meanLength.toFixed(4)}`).join("  ")} (min ${c.mip.minMeanLength})`,
    );
  }
  process.exit(allOk ? 0 : 1);
}
