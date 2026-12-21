#!/usr/bin/env node
// art-screen-plate — a full-screen plate of ONE screen state.
//
//   node .playdreams/scripts/art-screen-plate.mjs --spec screen-spec.json
//
// The two-state reconstruction in art-plate-run.mjs answers "what is BEHIND the
// chrome". This answers the simpler question: "what does this screen look like",
// for a state the footage shows outright — a title screen, a level-complete
// screen, a transition wash, a solid fill. The per-pixel median over the frames
// the state is on removes drifting particles and confetti and keeps the screen.
//
// It makes NO reconstruction claim. Chrome that is genuinely part of the state
// stays in the plate, `separation` is `rectangular`, and the sidecar says which
// frames it came from and at what real clip timestamps — so a plate can never be
// mistaken for a recovered backdrop.
//
// Uniformity is MEASURED, not asserted: a state that looks like a flat fill has
// its min/max/spread recorded, so "this transition is one solid colour" is a
// number in the sidecar rather than a claim in a sentence.
//
// EXTRACTION IS REFUSED WITHOUT A RIGHTS DECLARATION — same gate as its siblings.
import "./lib/script-run.mjs";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { lumaRgb, stackStats } from "./art-plate.mjs";
import { checkRights } from "./art-extract-rights.mjs";
import { buildPlateSidecar, encodePlatePng } from "./art-plate-emit.mjs";
import { readBand } from "./art-plate-run.mjs";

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
  if (!out.spec) throw new Error("need --spec <screen-spec.json>");
  return out;
}

// How flat the plate is, in luma. A transition fill reads spread 0; a painted
// screen reads tens. The caller does not decide which — the measurement does.
export function uniformity(rgba, pixels) {
  let lo = 255;
  let hi = 0;
  let sum = 0;
  for (let p = 0; p < pixels; p++) {
    const o = p * 4;
    const l = lumaRgb(rgba[o], rgba[o + 1], rgba[o + 2]);
    if (l < lo) lo = l;
    if (l > hi) hi = l;
    sum += l;
  }
  return {
    lumaMin: +lo.toFixed(2),
    lumaMax: +hi.toFixed(2),
    lumaMean: +(sum / pixels).toFixed(2),
    lumaSpread: +(hi - lo).toFixed(2),
    uniform: hi - lo < 1,
  };
}

// Median across the state's frames, band by band. Also returns the mean fraction
// of frames that agreed with the median — a state that holds still scores near 1,
// one still animating scores low, and that number goes in the sidecar as the
// honest measure of how settled the plate is.
export function buildPlate(spec, fd, bandRows) {
  const { width, height } = spec;
  const data = Buffer.alloc(width * height * 4);
  const idx = spec.frames.map((f) => f.index);
  let agreeSum = 0;
  for (let y0 = 0; y0 < height; y0 += bandRows) {
    const rows = Math.min(bandRows, height - y0);
    const pixels = rows * width;
    const s = stackStats(
      idx.map((f) => readBand(fd, f, y0, rows, width, height)),
      pixels,
      spec.tuning,
    );
    for (let p = 0; p < pixels; p++) {
      const d = (y0 * width + p) * 4;
      data[d] = s.median[p * 3];
      data[d + 1] = s.median[p * 3 + 1];
      data[d + 2] = s.median[p * 3 + 2];
      data[d + 3] = 255;
      agreeSum += s.agree[p];
    }
  }
  return { data, stability: +(agreeSum / (width * height * idx.length)).toFixed(4) };
}

export function runScreenPlate(spec, opts = {}) {
  if (!Array.isArray(spec.frames) || !spec.frames.length)
    throw new Error("spec.frames must list at least one { index, tS }");
  const bandRows = opts.band || spec.bandRows || DEFAULT_BAND_ROWS;
  const outDir = resolve(spec.out);
  mkdirSync(outDir, { recursive: true });
  const fd = openSync(resolve(spec.raw), "r");
  let plate;
  try {
    plate = buildPlate(spec, fd, bandRows);
  } finally {
    closeSync(fd);
  }
  const uni = uniformity(plate.data, spec.width * spec.height);
  writeFileSync(
    join(outDir, `${spec.label}.png`),
    encodePlatePng({ width: spec.width, height: spec.height, data: plate.data }),
  );
  const sidecar = buildPlateSidecar({
    ...spec,
    sourceMode: spec.frames.length === 1 ? "single-frame" : "temporal-median-plate",
    sourceFrames: {
      count: spec.frames.length,
      samplingFps: spec.samplingFps ?? null,
      timestampsS: spec.frames.map((f) => f.tS),
      windowsS: spec.windowsS ?? null,
    },
    coverage: null,
    separationNotes: [
      "a full-screen state plate IS the rectangle; nothing is keyed out, nothing reconstructed",
    ],
    screenPlate: { stability: plate.stability, uniformity: uni },
  });
  writeFileSync(join(outDir, `${spec.label}.json`), `${JSON.stringify(sidecar, null, 2)}\n`);
  return { label: spec.label, uniformity: uni, stability: plate.stability, outDir };
}

export function run(argv) {
  const args = parseArgs(argv);
  const spec = JSON.parse(readFileSync(resolve(args.spec), "utf8"));
  const rights = checkRights(spec.rights);
  if (!rights.ok) {
    process.stderr.write(`${rights.reason}\n`);
    return 2;
  }
  if (!existsSync(resolve(spec.raw))) throw new Error(`raw cache not found: ${spec.raw}`);
  const r = runScreenPlate({ ...spec, rights }, { band: args.band });
  process.stdout.write(
    `${r.label}: ${spec.width}x${spec.height} from ${spec.frames.length} frame(s), ` +
      `stability ${r.stability}, luma ${r.uniformity.lumaMin}..${r.uniformity.lumaMax}` +
      `${r.uniformity.uniform ? " (UNIFORM fill)" : ""}\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-screen-plate: ${err.message}\n`);
    process.exitCode = 1;
  }
}
