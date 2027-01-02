#!/usr/bin/env node
// art-plate-run — disk, argv and the band loop for art-plate.mjs.
//
//   node .playdreams/scripts/art-plate-run.mjs --spec plate-spec.json
//
// The spec names a raw RGB24 frame cache (one ffmpeg pass, `-vf fps=N -f rawvideo
// -pix_fmt rgb24`), the frame indices of the two screen states, the known-UI boxes
// to subtract, and the rights declaration. Frames are read BAND BY BAND out of the
// cache, so a 300-frame 576x1280 stack never has to fit in memory, and every band
// is checkpointed — a run killed by a watchdog resumes instead of restarting.
// Emission and its invariants live in art-plate-emit.mjs.
//
// EXTRACTION IS REFUSED WITHOUT A RIGHTS DECLARATION — same gate as its siblings.
import "./lib/script-run.mjs";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkRights } from "./art-extract-rights.mjs";
import {
  applyGain,
  backdropCeiling,
  calibrateQuantile,
  conflictBands,
  coverageSummary,
  decidePixel,
  diagnoseHoles,
  emptyCounts,
  fitToneGain,
  lumaRgb,
  MASK_LEVELS,
  PIXEL_CLASSES,
  PLATE_DEFAULTS,
  stackStats,
} from "./art-plate.mjs";
import {
  buildRunSidecar,
  DEFAULT_REJECT_DILATION,
  encodePlatePng,
  gateAlpha,
  opaquePlane,
} from "./art-plate-emit.mjs";

export const DEFAULT_BAND_ROWS = 80;

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (!["spec", "band"].includes(k)) throw new Error(`unknown flag --${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
    i += 1;
    out[k] = k === "band" ? Number(v) : v;
  }
  if (!out.spec) throw new Error("need --spec <plate-spec.json>");
  return out;
}

// Read `rows` rows of frame `f` out of the raw cache. One positioned read per
// frame per band: no full-frame buffer ever exists.
export function readBand(fd, f, y0, rows, width, height) {
  const rowBytes = width * 3;
  const buf = Buffer.allocUnsafe(rows * rowBytes);
  readSync(fd, buf, 0, buf.length, f * height * rowBytes + y0 * rowBytes);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
}

// The two-state decision over a whole frame. `gain` carries state B into state A's
// tone space first, so a scrim is not mistaken for a disagreement.
export function decideBand(statsA, statsB, pixels, opts = {}, gain = [1, 1, 1]) {
  const rgb = new Uint8Array(pixels * 3);
  const alpha = new Uint8Array(pixels);
  const classes = new Uint8Array(pixels);
  const counts = emptyCounts();
  const bLit = new Uint8Array(pixels * 3);
  const gaps = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) {
    const o = p * 3;
    let gap = 0;
    for (let c = 0; c < 3; c++) {
      bLit[o + c] = applyGain(statsB.median[o + c], gain[c]);
      gap = Math.max(gap, Math.abs(statsA.median[o + c] - bLit[o + c]));
    }
    gaps[p] = Math.min(255, gap);
  }
  // Pass 1 fixes the corroborated pixels, because their luma distribution IS the
  // measured backdrop and pass 2's ceiling has to come from it, not from a guess.
  const { corroborateTol } = { ...PLATE_DEFAULTS, ...opts };
  const lumas = [];
  for (let p = 0; p < pixels; p++) {
    if (gaps[p] > corroborateTol) continue;
    const o = p * 3;
    lumas.push(lumaRgb(statsA.median[o], statsA.median[o + 1], statsA.median[o + 2]));
  }
  const ceiling = backdropCeiling(lumas, opts);
  for (let p = 0; p < pixels; p++) {
    const o = p * 3;
    const a = { rgb: [statsA.median[o], statsA.median[o + 1], statsA.median[o + 2]] };
    const b = { rgb: [bLit[o], bLit[o + 1], bLit[o + 2]] };
    const d = decidePixel(a, b, gaps[p], ceiling, opts);
    counts[d.cls] += 1;
    classes[p] = PIXEL_CLASSES.indexOf(d.cls);
    if (d.rgb) {
      rgb[o] = d.rgb[0];
      rgb[o + 1] = d.rgb[1];
      rgb[o + 2] = d.rgb[2];
      alpha[p] = 255;
    }
  }
  return { rgb, alpha, classes, counts, ceiling: +ceiling.toFixed(2) };
}

function loadStack(fd, indices, y0, rows, width, height) {
  return indices.map((f) => readBand(fd, f, y0, rows, width, height));
}

// Phase 1: per-pixel temporal stats for both states, band by band so the frame
// stacks never all sit in memory. The stats do (~3 MB a state) — phase 2 needs
// them whole to fit the tone gain globally.
function statsPass(spec, fd, bandRows, ckPath) {
  const { width, height } = spec;
  const cands = spec.calibrateQuantiles ?? [];
  const mk = (n) => ({
    median: new Uint8Array(width * height * 3),
    range: new Uint8Array(width * height),
    alt: Array.from({ length: n }, () => new Uint8Array(width * height * 3)),
  });
  const A = mk(cands.length);
  const B = mk(0);
  for (let y0 = 0; y0 < height; y0 += bandRows) {
    const rows = Math.min(bandRows, height - y0);
    const pixels = rows * width;
    for (const [side, idx, tune] of [
      [A, spec.statesA, { ...spec.tuning, extraQuantiles: cands }],
      [B, spec.statesB, spec.tuning],
    ]) {
      const s = stackStats(loadStack(fd, idx, y0, rows, width, height), pixels, tune);
      side.median.set(s.median, y0 * width * 3);
      side.range.set(s.range, y0 * width);
      s.alt.forEach((plane, k) => {
        side.alt[k].set(plane, y0 * width * 3);
      });
    }
    writeFileSync(
      ckPath,
      `${JSON.stringify({ label: spec.label, phase: "stats", rowsDone: y0 + rows, height })}\n`,
    );
  }
  return { A, B, cands };
}

// Pick state A's estimator by measurement: fit the tone gain for each candidate,
// ask how much of the frame state B then corroborates, and keep the winner.
function chooseEstimator(stats, pixels, spec) {
  const withMedian = [{ q: spec.tuning?.valueQuantile ?? 0.5, plane: stats.A.median }].concat(
    stats.cands.map((q, k) => ({ q, plane: stats.A.alt[k] })),
  );
  const scored = withMedian.map((c) => {
    const tone = spec.toneGain
      ? { gain: spec.toneGain, samples: null, minLevel: null }
      : fitToneGain(c.plane, stats.B.median, pixels, spec.tuning);
    const lit = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels * 3; i++) lit[i] = applyGain(stats.B.median[i], tone.gain[i % 3]);
    const [score] = calibrateQuantile([c], lit, pixels, spec.tuning);
    return { ...c, tone, lit, score };
  });
  scored.sort((x, y) => y.score.corroboratedFraction - x.score.corroboratedFraction);
  return { best: scored[0], calibration: scored.map((s) => s.score) };
}

export function runPlate(spec, opts = {}) {
  const bandRows = opts.band || spec.bandRows || DEFAULT_BAND_ROWS;
  const { width, height } = spec;
  const outDir = resolve(spec.out);
  mkdirSync(outDir, { recursive: true });
  const ckPath = join(outDir, `${spec.label}.progress.json`);
  const fd = openSync(resolve(spec.raw), "r");
  let stats;
  try {
    stats = statsPass(spec, fd, bandRows, ckPath);
  } finally {
    closeSync(fd);
  }
  const pixels = width * height;
  const { best, calibration } = chooseEstimator(stats, pixels, spec);
  const tone = { ...best.tone, chosenQuantile: best.q, calibration };
  const band = decideBand(
    { median: best.plane, range: stats.A.range },
    stats.B,
    pixels,
    spec.tuning,
    tone.gain,
  );
  const counts = band.counts;
  const plate = Buffer.alloc(width * height * 4);
  const mask = Buffer.alloc(width * height * 4);
  const classes = new Uint8Array(width * height);
  writeBand(plate, mask, classes, band, 0, width * height);
  const coverage = coverageSummary(counts, width * height);
  const bands = conflictBands(classes, width, height);
  const holes = diagnoseHoles(classes, stats.A.range, stats.B.range, pixels, spec.tuning);
  const png = (data) => encodePlatePng({ width, height, data });
  const write = (suffix, data) => {
    const file = `${spec.label}${suffix}.png`;
    writeFileSync(join(outDir, file), png(data));
    return file;
  };
  // The default filename is the STRICT one: whoever picks the asset up without
  // reading the sidecar gets the conservative plate, not the permissive one.
  const radius = spec.rejectDilation ?? DEFAULT_REJECT_DILATION;
  const dil = {
    width,
    height,
    radius,
    exclude: spec.excludeRegions ?? [],
    excludeMargin: spec.excludeMargin ?? 0,
  };
  const strict = gateAlpha(plate, classes, pixels, new Set([0]), dil);
  const loose = gateAlpha(plate, classes, pixels, new Set([0, 1, 2]), dil);
  const files = {
    plate: write("", strict.data),
    recovered: write(".recovered", loose.data),
    rawMedian: write(".raw-median", opaquePlane(best.plane, pixels)),
    coverageMask: write(".coverage", mask),
  };
  const dilation = {
    radiusPx: radius,
    why:
      "the rejected set is grown by this radius because an antialiased occluder EDGE is a " +
      "blend of furniture and background: the two states differ less there than over the " +
      "solid core, so the fringe corroborates and survives as a readable ghost halo.",
    excludedRegions: (spec.excludeRegions ?? []).length,
    excludeMargin: spec.excludeMargin ?? 0,
    opaqueFromCorroborationAlone: strict.opaqueFromClasses,
    opaqueAfterKnownUiSubtraction: strict.opaqueAfterBoxes,
    opaqueBeforeDilation: coverage.counts.corroborated,
    opaqueAfterDilation: strict.opaque,
    backgroundSpent: coverage.counts.corroborated - strict.opaque,
  };
  const sidecar = buildRunSidecar({
    spec,
    pixels,
    strict,
    coverage,
    holes,
    dilation,
    files,
    tone,
    ceiling: band.ceiling,
    bands,
  });
  writeFileSync(join(outDir, `${spec.label}.json`), `${JSON.stringify(sidecar, null, 2)}\n`);
  return { coverage, bands, tone, holes, files, dilation, plate: join(outDir, files.plate) };
}

function writeBand(plate, mask, classes, band, pixelOffset, pixels) {
  for (let p = 0; p < pixels; p++) {
    const dst = (pixelOffset + p) * 4;
    const src = p * 3;
    plate[dst] = band.rgb[src];
    plate[dst + 1] = band.rgb[src + 1];
    plate[dst + 2] = band.rgb[src + 2];
    plate[dst + 3] = band.alpha[p];
    const lvl = MASK_LEVELS[PIXEL_CLASSES[band.classes[p]]];
    mask[dst] = lvl;
    mask[dst + 1] = lvl;
    mask[dst + 2] = lvl;
    mask[dst + 3] = 255;
    classes[pixelOffset + p] = band.classes[p];
  }
}

// The shipping asset is gated on CORROBORATION, not on coverage. A pixel that had
// plenty of samples still tells you nothing if every one of those samples was
// occluder — coverage measures whether a pixel was sampled, corroboration measures
// whether what was sampled is background. Alpha is binary, never feathered:
// partial opacity would imply a confidence between "known" and "unknown" that
// nothing here measures. The gating and its four-channel invariant live in
// art-plate-emit.mjs.

export function run(argv) {
  const args = parseArgs(argv);
  const spec = JSON.parse(readFileSync(resolve(args.spec), "utf8"));
  const rights = checkRights(spec.rights);
  if (!rights.ok) {
    process.stderr.write(`${rights.reason}\n`);
    return 2;
  }
  if (!existsSync(resolve(spec.raw))) throw new Error(`raw cache not found: ${spec.raw}`);
  const r = runPlate({ ...spec, rights }, { band: args.band });
  const n = spec.width * spec.height;
  const d = r.dilation;
  const row = (label, v) =>
    `  ${label.padEnd(34)} ${String(v).padStart(7)}  ${((100 * v) / n).toFixed(2)}%\n`;
  process.stdout.write(
    `${spec.label}: SHIPPED OPAQUE ${((100 * d.opaqueAfterDilation) / n).toFixed(2)}% ` +
      `— the only number that says how much of this plate is real\n` +
      row("corroborated by two states", d.opaqueFromCorroborationAlone) +
      row(`minus ${d.excludedRegions} known-UI boxes`, d.opaqueAfterKnownUiSubtraction) +
      row(`minus ${d.radiusPx}px edge dilation (SHIPPED)`, d.opaqueAfterDilation) +
      `  holes: ${r.holes.notCorroborated} not corroborated; coverage ` +
      `${((100 * r.coverage.coverageFraction) / 1).toFixed(2)}% is a DIAGNOSTIC and overstates\n` +
      `  ${r.plate}\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-plate-run: ${err.message}\n`);
    process.exitCode = 1;
  }
}
